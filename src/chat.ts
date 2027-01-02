import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  posix,
  relative,
  resolve,
  sep,
  win32,
} from "node:path";
import * as vscode from "vscode";
import {
  isAuthRequiredError,
  normalizeConfigOptions,
  type AcpClient,
  type AcpElicitationRequest,
  type AcpPermissionRequest,
  type AcpSessionUpdateEvent,
  type ContentBlock,
  type PermissionOutcome,
  type SessionConfigState,
} from "./acp";
import type { AuthManager } from "./auth";
import {
  MAX_CLIPBOARD_PNG_BYTES,
  copyPngToClipboard,
  decodePngDataUrl,
} from "./clipboard";
import { buildElicitationAnswers, formatElicitationAnswer } from "./elicitation";
import {
  buildNotificationUri,
  readEditorNotificationMeta,
  sendNativeNotification,
} from "./notify";
import {
  DEFAULT_MCP_CONFIG_PATH,
  DEFAULT_SETTINGS_PATH,
  addMcpServer,
  addPermissionRule,
  formatSettingUpdateError,
  getRemoteControlStatus,
  listMcpServers,
  listPlugins,
  listSessionArtifacts,
  readExtensionSettings,
  readPermissionsConfig,
  readQueueBehavior,
  removeMcpServer,
  removePermissionRule,
  resolveBrainDir,
  restartRemoteControl,
  setPermissionFlag,
  startRemoteControl,
  stopRemoteControl,
  toggleMcpServer,
  togglePlugin,
  updateExtensionSetting,
} from "./panels";
import {
  BYPASS_MODE_ID,
  BYPASS_MODE_OPTION,
  deriveAlwaysAllowRule,
  evaluatePermission,
  formatPermissionRule,
  pickAllowOption,
  withBypassMode,
} from "./permissions";
import { expandHome, normalizeAcpCwd } from "./proxy";
import { fetchQuota } from "./quota";
import { maskSensitiveText } from "./redact";
import { buildWebviewHtml, getWorkspaceCwd } from "./sessions";
import type {
  Attachment,
  AuthUiState,
  ChatMessage,
  ChatState,
  ChatToHostMessage,
  ConfigOption,
  ElicitationAction,
  ElicitationPrompt,
  ElicitationResult,
  HostToChatMessage,
  InlineImage,
  LoadableModalKind,
  ModalData,
  NoticeTone,
  PermissionPrompt,
  PersistedWebviewState,
  QueueBehavior,
  QueuedPrompt,
  SelectionContext,
  ServerStatus,
  SessionSummary,
  SessionTabStatus,
  SlashCommand,
  ToolCall,
  ToolDiff,
  ToolLocation,
  ToolStatus,
  TurnUsage,
  Usage,
} from "./types";

export interface OpenPathExternallyOptions {
  platform?: NodeJS.Platform;
  execFileFn?: (
    file: string,
    args: string[],
    options: {
      env?: NodeJS.ProcessEnv;
      timeout?: number;
      windowsHide?: boolean;
    },
    callback: (error: Error | null, stdout?: string, stderr?: string) => void,
  ) => unknown;
  openExternalFn?: (uri: vscode.Uri) => Thenable<boolean> | Promise<boolean>;
}

/**
 * Open a local file with the OS default application.
 *
 * On Windows, `vscode.env.openExternal(vscode.Uri.file(...))` converts the path
 * into a percent-encoded `file:///c%3A/...` URL for Electron's `shell.openExternal`,
 * which frequently fails with Win32 `0x2` (file not found) for `.mp4`, `.html`,
 * Cyrillic, or space-containing paths. Invoking PowerShell `Start-Process` with
 * the native filesystem path passed via `AGY_OPEN_PATH` avoids both `file:///`
 * mangling and shell-escaping pitfalls.
 */
export async function openPathExternally(
  fsPath: string,
  opts?: OpenPathExternallyOptions,
): Promise<boolean> {
  const platform = opts?.platform ?? process.platform;
  if (platform === "win32") {
    const execFn = opts?.execFileFn ?? execFile;
    await new Promise<void>((resolvePromise, rejectPromise) => {
      execFn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-WindowStyle",
          "Hidden",
          "-Command",
          "Start-Process -FilePath $env:AGY_OPEN_PATH",
        ],
        {
          env: { ...process.env, AGY_OPEN_PATH: fsPath },
          timeout: 10_000,
          windowsHide: true,
        },
        (error, _stdout, stderr) => {
          if (error) {
            const detail = typeof stderr === "string" ? stderr.trim() : "";
            rejectPromise(new Error(detail || error.message));
            return;
          }
          resolvePromise();
        },
      );
    });
    return true;
  }
  const openExt =
    opts?.openExternalFn ?? ((uri: vscode.Uri) => vscode.env.openExternal(uri));
  return Boolean(await openExt(vscode.Uri.file(fsPath)));
}

export const DIFF_SCHEME = "agy-code-diff";
const CHAT_VIEW_TYPE = "agyCode.chat";
const RECOVERY_STORAGE_KEY = "agyCode.recovery.v1";
const OPEN_TABS_STORAGE_KEY = "agyCode.openTabs.v1";

export interface OpenTabRecord {
  sessionId: string;
  title: string;
  cwd: string;
  viewColumn?: number;
  active: boolean;
}

export class OpenTabStore {
  private readonly storage?: vscode.Memento;

  constructor(storage?: vscode.Memento) {
    this.storage = storage;
  }

  list(): OpenTabRecord[] {
    const raw = this.storage?.get<unknown>(OPEN_TABS_STORAGE_KEY);
    if (!Array.isArray(raw)) {
      return [];
    }
    const records: OpenTabRecord[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const obj = entry as Record<string, unknown>;
      const sessionId = asString(obj.sessionId)?.trim();
      if (!sessionId || sessionId.startsWith("pending-")) {
        continue;
      }
      records.push({
        sessionId,
        title: asString(obj.title) ?? "",
        cwd: asString(obj.cwd) ?? "",
        viewColumn: asNumber(obj.viewColumn),
        active: Boolean(obj.active),
      });
    }
    return records;
  }

  save(records: OpenTabRecord[]): Thenable<void> | void {
    if (!this.storage) {
      return;
    }
    const next: OpenTabRecord[] = [];
    for (const record of records) {
      const sessionId = record.sessionId.trim();
      if (!sessionId || sessionId.startsWith("pending-")) {
        continue;
      }
      next.push({
        sessionId,
        title: record.title,
        cwd: record.cwd,
        viewColumn: record.viewColumn,
        active: record.active,
      });
    }
    return this.storage.update(OPEN_TABS_STORAGE_KEY, next);
  }
}

export function findChatWebviewTabs<T extends { input: unknown }>(
  tabGroups: readonly { readonly tabs: readonly T[] }[],
): T[] {
  const result: T[] = [];
  for (const group of tabGroups) {
    for (const tab of group.tabs) {
      const input = tab.input;
      if (!input || typeof input !== "object") {
        continue;
      }
      const viewType = asString((input as { viewType?: unknown }).viewType);
      if (viewType?.endsWith(CHAT_VIEW_TYPE)) {
        result.push(tab);
      }
    }
  }
  return result;
}

export interface InterruptedSession {
  running: boolean;
  queued: QueuedPrompt[];
  updatedAt: number;
}

export class RecoveryStore {
  private readonly storage?: vscode.Memento;

  constructor(storage?: vscode.Memento) {
    this.storage = storage;
  }

  private readAll(): Record<string, InterruptedSession> {
    const raw = this.storage?.get<Record<string, InterruptedSession>>(
      RECOVERY_STORAGE_KEY,
    );
    return raw && typeof raw === "object" ? { ...raw } : {};
  }

  save(sessionId: string, entry: InterruptedSession): Thenable<void> | void {
    if (!this.storage || !sessionId || sessionId.startsWith("pending-")) {
      return;
    }
    const map = this.readAll();
    map[sessionId] = {
      running: entry.running,
      queued: [...entry.queued],
      updatedAt: entry.updatedAt,
    };
    return this.storage.update(RECOVERY_STORAGE_KEY, map);
  }

  clear(sessionId: string): Thenable<void> | void {
    if (!this.storage || !sessionId) {
      return;
    }
    const map = this.readAll();
    if (!(sessionId in map)) {
      return;
    }
    delete map[sessionId];
    return this.storage.update(RECOVERY_STORAGE_KEY, map);
  }

  consume(sessionId: string): InterruptedSession | undefined {
    if (!this.storage || !sessionId) {
      return undefined;
    }
    const map = this.readAll();
    const entry = map[sessionId];
    if (!entry) {
      return undefined;
    }
    delete map[sessionId];
    void this.storage.update(RECOVERY_STORAGE_KEY, map);
    return entry;
  }
}

const MAX_SELECTION_BYTES = 32 * 1024;
const MAX_TEXT_FILE_BYTES = 512 * 1024;
const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DIFF_ENTRIES = 60;
const EXTENSION_ID = "boymep.agy-code";
const REMOTE_SYNC_INTERVAL_MS = 12_000;
const REMOTE_PROBE_INTERVAL_MS = 30_000;
const REMOTE_PROBE_THROTTLE_MS = 30_000;
const REMOTE_TURN_IDLE_MS = 5_000;
const CANCEL_DRAIN_TIMEOUT_MS = 10_000;
const PROMPT_CANCELLING_RE = /the running prompt is being cancelled/i;
const PROMPT_WAITING_INPUT_RE = /waiting for a permission or question answer/i;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

const OPEN_IMAGE_EXTS = new Set([...Object.keys(IMAGE_MIME), ".bmp", ".ico"]);
const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const WIN_DRIVE_RE = /^[a-zA-Z]:[\\/]/;

function safeDecodeUri(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function stripFileUri(clean: string, platform: NodeJS.Platform): string {
  let stripped = clean.replace(/^file:\/\/(?:localhost)?/i, "");
  if (stripped === clean) {
    stripped = clean.replace(/^file:/i, "");
  } else if (platform === "win32" && stripped && !stripped.startsWith("/")) {
    stripped = `//${stripped}`;
  }
  return safeDecodeUri(stripped);
}

export function resolveLocalFileTarget(
  raw: string,
  cwd: string,
  homeDir: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): { path: string; line?: number } | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }

  let line: number | undefined;
  const hashIdx = trimmed.indexOf("#");
  if (hashIdx >= 0) {
    const match = trimmed.slice(hashIdx + 1).match(/^L(\d+)/i);
    if (match) {
      line = Number(match[1]);
    }
  }

  const clean = trimmed.split(/[?#]/, 1)[0];
  if (!clean) {
    return undefined;
  }

  const pathApi = platform === "win32" ? win32 : posix;
  let candidate: string;
  if (/^file:/i.test(clean)) {
    candidate = normalizeAcpCwd(stripFileUri(clean, platform), platform);
  } else if (WIN_DRIVE_RE.test(clean)) {
    candidate = normalizeAcpCwd(clean, platform);
  } else if (URI_SCHEME_RE.test(clean)) {
    return undefined;
  } else {
    candidate = normalizeAcpCwd(expandHome(clean, homeDir), platform);
  }

  if (!candidate) {
    return undefined;
  }

  const normalizedCwd = cwd ? normalizeAcpCwd(cwd, platform) : "";
  const resolved = pathApi.isAbsolute(candidate)
    ? pathApi.resolve(candidate)
    : normalizedCwd
      ? pathApi.resolve(normalizedCwd, candidate)
      : pathApi.resolve(candidate);
  return { path: resolved, line };
}

export function resolveLocalImagePath(
  src: string,
  cwd: string,
  homeDir: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const target = resolveLocalFileTarget(src, cwd, homeDir, platform);
  if (!target) {
    return undefined;
  }
  const pathApi = platform === "win32" ? win32 : posix;
  const ext = pathApi.extname(target.path).toLowerCase();
  return IMAGE_MIME[ext] ? target.path : undefined;
}

export function getRevealLabel(
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "darwin") {
    return "Reveal in Finder";
  }
  if (platform === "win32") {
    return "Reveal in File Explorer";
  }
  return "Open containing folder";
}

export function formatOpenFileError(
  filePath: string,
  err: unknown,
  exists: boolean,
): { message: string; canOpenExternal: boolean; canReveal: boolean } {
  const name = win32.basename(filePath) || filePath;
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const code =
    err && typeof err === "object" && "code" in err
      ? (err as { code?: unknown }).code
      : undefined;

  if (/binary|unsupported text encoding|cannot be opened as text/i.test(raw)) {
    return {
      message: `Cannot open "${name}" in VS Code (binary file)`,
      canOpenExternal: exists,
      canReveal: exists,
    };
  }

  if (!exists || code === "ENOENT" || /\bENOENT\b/i.test(raw)) {
    return {
      message: `File not found: "${name}"`,
      canOpenExternal: false,
      canReveal: false,
    };
  }

  const shortReason =
    raw
      .replace(/^cannot open file:\/\/\S+(?:\s+Detail:\s*|:\s*|$)/i, "")
      .trim() || "Unable to open file";
  return {
    message: `Could not open "${name}": ${shortReason}`,
    canOpenExternal: exists,
    canReveal: exists,
  };
}

export function parseDroppedUri(
  raw: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("#")) {
    return undefined;
  }

  const pathApi = platform === "win32" ? win32 : posix;
  let candidate: string;
  if (/^file:/i.test(trimmed)) {
    const clean = trimmed.split(/[?#]/, 1)[0];
    candidate = normalizeAcpCwd(stripFileUri(clean, platform), platform);
  } else if (WIN_DRIVE_RE.test(trimmed)) {
    candidate = normalizeAcpCwd(trimmed, platform);
  } else if (URI_SCHEME_RE.test(trimmed)) {
    return undefined;
  } else {
    candidate = normalizeAcpCwd(trimmed, platform);
  }

  if (!candidate || !pathApi.isAbsolute(candidate)) {
    return undefined;
  }
  return pathApi.resolve(candidate);
}

export function finishActiveThought(
  msg: ChatMessage,
  now = Date.now(),
): void {
  const last = msg.parts?.at(-1);
  if (
    last?.type === "thought" &&
    last.startedAt !== undefined &&
    last.durationMs === undefined
  ) {
    last.durationMs = Math.max(0, now - last.startedAt);
  }
}

export function appendThoughtPart(
  msg: ChatMessage,
  text: string,
  now?: number,
): void {
  if (!text) {
    return;
  }
  msg.parts ??= [];
  const last = msg.parts.at(-1);
  if (last?.type === "thought" && last.durationMs === undefined) {
    last.text += text;
  } else {
    msg.parts.push({
      type: "thought",
      text,
      ...(now !== undefined ? { startedAt: now } : {}),
    });
  }
}

export function appendTextPart(
  msg: ChatMessage,
  text: string,
  now?: number,
): void {
  if (!text) {
    return;
  }
  if (now !== undefined) {
    finishActiveThought(msg, now);
  }
  msg.parts ??= [];
  const last = msg.parts.at(-1);
  if (last?.type === "text") {
    last.text += text;
  } else {
    msg.parts.push({ type: "text", text });
  }
}

export function appendToolPart(
  msg: ChatMessage,
  toolCallId: string,
  now?: number,
): void {
  if (!toolCallId) {
    return;
  }
  msg.parts ??= [];
  if (msg.parts.some((p) => p.type === "tool" && p.toolCallId === toolCallId)) {
    return;
  }
  if (now !== undefined) {
    finishActiveThought(msg, now);
  }
  msg.parts.push({ type: "tool", toolCallId });
}

export function shouldSyncSession(
  remoteUpdatedAt: string | undefined,
  lastSyncedAt: string | undefined,
): boolean {
  if (!remoteUpdatedAt || !lastSyncedAt || remoteUpdatedAt === lastSyncedAt) {
    return false;
  }
  const remoteMs = Date.parse(remoteUpdatedAt);
  const lastMs = Date.parse(lastSyncedAt);
  if (Number.isFinite(remoteMs) && Number.isFinite(lastMs)) {
    return remoteMs > lastMs;
  }
  return remoteUpdatedAt !== lastSyncedAt;
}

export function canQuietRefreshTab(opts: {
  disposed: boolean;
  visible: boolean;
  replayMode: boolean;
  refreshing: boolean;
  remoteTurnActive?: boolean;
  state: Pick<
    ChatState,
    | "sessionId"
    | "running"
    | "loading"
    | "pendingPermission"
    | "pendingElicitation"
  >;
}): boolean {
  const { disposed, visible, replayMode, refreshing, remoteTurnActive, state } =
    opts;
  return (
    !disposed &&
    visible &&
    !replayMode &&
    !refreshing &&
    !remoteTurnActive &&
    Boolean(state.sessionId) &&
    !state.sessionId.startsWith("pending-") &&
    !state.running &&
    !state.loading &&
    !state.pendingPermission &&
    !state.pendingElicitation
  );
}

export function messagesDigest(messages: ChatMessage[]): string {
  const summary = messages
    .map((m) => {
      const toolStatuses = m.tools?.map((t) => t.status).join("") ?? "";
      return `${m.role}:${m.text.length}:${m.thoughts?.length ?? 0}:${m.tools?.length ?? 0}:${toolStatuses}:${m.parts?.length ?? 0}:${m.images?.length ?? 0}:${m.answers?.length ?? 0}`;
    })
    .join(";");
  const tail = messages.at(-1)?.text.slice(-128) ?? "";
  return `${messages.length}|${summary}|${tail}`;
}

export const INITIAL_MESSAGE_WINDOW = 40;
export const OLDER_MESSAGES_PAGE_SIZE = 40;
const MAX_OLDER_MESSAGES_PAGE_SIZE = 200;

export function buildWindowedState(
  state: ChatState,
  windowSize: number = INITIAL_MESSAGE_WINDOW,
): ChatState {
  const totalMessages = state.messages.length;
  const clampedWindow = Math.max(
    1,
    Number.isFinite(windowSize)
      ? Math.floor(windowSize)
      : INITIAL_MESSAGE_WINDOW,
  );
  if (totalMessages <= clampedWindow) {
    return {
      ...state,
      totalMessages,
      hasOlderMessages: false,
    };
  }
  const start = totalMessages - clampedWindow;
  return {
    ...state,
    messages: state.messages.slice(start),
    totalMessages,
    hasOlderMessages: true,
  };
}

export class DiffContentProvider implements vscode.TextDocumentContentProvider {
  private readonly contents = new Map<string, string>();
  private counter = 0;

  register(fileName: string, side: "before" | "after", text: string): vscode.Uri {
    const id = ++this.counter;
    const safeName = basename(fileName) || "diff.txt";
    const uri = vscode.Uri.from({
      scheme: DIFF_SCHEME,
      path: `/${id}/${side}/${safeName}`,
    });
    this.contents.set(uri.toString(), text);
    if (this.contents.size > MAX_DIFF_ENTRIES) {
      const oldest = this.contents.keys().next().value;
      if (oldest) {
        this.contents.delete(oldest);
      }
    }
    return uri;
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.toString()) ?? "";
  }
}

export interface ChatSidebarBridge {
  upsertSession: (summary: SessionSummary) => void;
  markDraft: (sessionId: string) => void;
  discardSession: (sessionId: string) => void;
  updateSessionTitle: (sessionId: string, title: string) => void;
  touchSession: (sessionId: string) => void;
  setActiveSession: (sessionId?: string) => void;
  setRunning: (sessionId: string, running: boolean) => void;
  setTabStatus?: (sessionId: string, status: SessionTabStatus | null) => void;
  getCustomTitle: (sessionId: string) => string | undefined;
  getSessionUpdatedAt: (sessionId: string) => string | undefined;
  applyServerSessions: (sessions: SessionSummary[]) => void;
}

interface PendingPermissionEntry {
  resolve: (outcome: PermissionOutcome) => void;
  prompt: PermissionPrompt;
}

interface PendingElicitationEntry {
  resolve: (result: ElicitationResult) => void;
  prompt: ElicitationPrompt;
}

interface ChatTab {
  panel: vscode.WebviewPanel;
  state: ChatState;
  ready: boolean;
  disposed: boolean;
  shouldFocusComposer: boolean;
  replayMode: boolean;
  persisted: boolean;
  initFailed: boolean;
  turnToken: number;
  cancelEpoch: number;
  cancelledTurnToken?: number;
  pendingDispatches: number;
  activeAssistantId?: string;
  activePrompt?: Promise<void>;
  cancellingPrompt?: Promise<void>;
  dispatchLock: Promise<void>;
  lastSyncedUpdatedAt?: string;
  refreshing: boolean;
  refreshBuffer?: ChatMessage[];
  refreshAssistantId?: string;
  remoteTurnActive: boolean;
  remoteIdleTimer?: ReturnType<typeof setTimeout>;
  lastVisible: boolean;
  needsReload: boolean;
  pendingPermissions: Map<string, PendingPermissionEntry>;
  pendingElicitations: Map<string, PendingElicitationEntry>;
  /** Whether the tab has an unread finished/errored turn from the background. */
  unread?: boolean;
  /** Last status-dot icon state applied to the webview panel. */
  iconState?: SessionTabStatus;
  /** Last sessionId/status reported to the sidebar for this tab. */
  reportedSidebarSessionId?: string;
  reportedSidebarStatus?: SessionTabStatus;
  /** Number of trailing messages currently windowed to the webview. */
  visibleMessageWindow: number;
}

function isModeConfigOption(opt: ConfigOption): boolean {
  return opt.id === "mode" || opt.category === "mode";
}

function withBypassConfigOptions(
  options: ConfigOption[],
  preserveBypass = false,
): ConfigOption[] {
  return options.map((opt) => {
    if (!isModeConfigOption(opt)) {
      return opt;
    }
    const choices =
      opt.options.length > 0 &&
      !opt.options.some((choice) => choice.value === BYPASS_MODE_ID)
        ? [
            ...opt.options,
            {
              value: BYPASS_MODE_ID,
              name: BYPASS_MODE_OPTION.name,
              description: BYPASS_MODE_OPTION.description,
            },
          ]
        : opt.options;
    const currentValue =
      preserveBypass && opt.currentValue === "auto"
        ? BYPASS_MODE_ID
        : opt.currentValue;
    return { ...opt, options: choices, currentValue };
  });
}

function setModeConfigValue(
  options: ConfigOption[],
  modeId: string,
): ConfigOption[] {
  return options.map((opt) =>
    isModeConfigOption(opt) ? { ...opt, currentValue: modeId } : opt,
  );
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sample = buf.subarray(0, 8192);
  return sample.includes(0);
}

function stripDataUrlPrefix(value: string): string {
  const match = value.match(/^data:[^;]+;base64,(.*)$/s);
  return match ? match[1] : value;
}

function parseImageBlock(raw: unknown): InlineImage | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.type === "content" && obj.content && typeof obj.content === "object") {
    return parseImageBlock(obj.content);
  }
  if (obj.type !== "image") {
    return undefined;
  }
  const rawData = asString(obj.data);
  if (!rawData) {
    return undefined;
  }
  const data = stripDataUrlPrefix(rawData);
  const mimeType = asString(obj.mimeType) || "image/png";
  const name = asString(obj.name) ?? asString(obj.uri);
  const id =
    asString(obj.id) ??
    `${mimeType}:${data.length}:${data.slice(0, 32)}:${data.slice(-16)}`;
  return { id, mimeType, data, name };
}

function extractUpdateImages(update: Record<string, unknown>): InlineImage[] {
  const content = update.content;
  const parts = Array.isArray(content) ? content : content ? [content] : [];
  const seen = new Set<string>();
  const images: InlineImage[] = [];
  for (const part of parts) {
    const img = parseImageBlock(part);
    if (!img || seen.has(img.id)) {
      continue;
    }
    seen.add(img.id);
    images.push(img);
  }
  return images;
}

function mergeImages(
  existing: InlineImage[] | undefined,
  incoming: InlineImage[],
): InlineImage[] {
  if (!existing || existing.length === 0) {
    return [...incoming];
  }
  const seen = new Set(existing.map((img) => img.id));
  const merged = [...existing];
  for (const img of incoming) {
    if (!seen.has(img.id)) {
      seen.add(img.id);
      merged.push(img);
    }
  }
  return merged;
}

function extractUpdateText(update: Record<string, unknown>): string {
  const content = update.content;
  if (typeof content === "string") {
    return content;
  }
  if (content && typeof content === "object") {
    if (Array.isArray(content)) {
      return content
        .map((part) => {
          if (!part || typeof part !== "object") {
            return "";
          }
          const rec = part as Record<string, unknown>;
          return typeof rec.text === "string" ? rec.text : "";
        })
        .join("");
    }
    const text = (content as Record<string, unknown>).text;
    if (typeof text === "string") {
      return text;
    }
  }
  return typeof update.text === "string" ? update.text : "";
}

function normalizeToolStatus(raw: unknown): ToolStatus {
  if (
    raw === "pending" ||
    raw === "in_progress" ||
    raw === "completed" ||
    raw === "failed"
  ) {
    return raw;
  }
  return "in_progress";
}

function formatPayload(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw === "string") {
    return raw;
  }
  try {
    return JSON.stringify(raw, null, 2);
  } catch {
    return String(raw);
  }
}

function formatPermissionDetail(raw?: string): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) {
    return raw;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const commandLine = asString((parsed as Record<string, unknown>).CommandLine);
      if (commandLine) {
        return commandLine;
      }
    }
  } catch {
    return raw;
  }
  return raw;
}

function parseLocations(raw: unknown): ToolLocation[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const result: ToolLocation[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    const filePath = asString(obj.path);
    if (!filePath) {
      continue;
    }
    result.push({
      path: filePath,
      line: asNumber(obj.line),
    });
  }
  return result.length > 0 ? result : undefined;
}

function parseToolContent(
  raw: unknown,
): { text?: string; diff?: ToolDiff; images?: InlineImage[] } {
  if (!Array.isArray(raw)) {
    return {};
  }
  const texts: string[] = [];
  const images: InlineImage[] = [];
  const seenImages = new Set<string>();
  let diff: ToolDiff | undefined;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    if (obj.type === "diff") {
      const filePath = asString(obj.path);
      const newText = asString(obj.newText);
      if (filePath && newText !== undefined) {
        diff = {
          path: filePath,
          oldText: asString(obj.oldText),
          newText,
        };
      }
      continue;
    }
    const image = parseImageBlock(obj);
    if (image) {
      if (!seenImages.has(image.id)) {
        seenImages.add(image.id);
        images.push(image);
      }
      continue;
    }
    if (obj.type === "content" && obj.content && typeof obj.content === "object") {
      const innerText = asString((obj.content as Record<string, unknown>).text);
      if (innerText) {
        texts.push(innerText);
      }
      continue;
    }
    const directText = asString(obj.text);
    if (directText) {
      texts.push(directText);
    }
  }
  return {
    text: texts.length > 0 ? texts.join("\n") : undefined,
    diff,
    images: images.length > 0 ? images : undefined,
  };
}

function parseSlashCommands(raw: unknown): SlashCommand[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const commands: SlashCommand[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    const name = asString(obj.name);
    if (!name) {
      continue;
    }
    const inputObj =
      obj.input && typeof obj.input === "object"
        ? (obj.input as Record<string, unknown>)
        : undefined;
    commands.push({
      name,
      description: asString(obj.description),
      inputHint: asString(inputObj?.hint) ?? asString(obj.inputHint),
    });
  }
  return commands;
}

export function parseSlashCommand(text: string): string | undefined {
  const match = text.trim().match(/^\/([a-zA-Z0-9_-]+)(?:\s|$)/);
  return match ? `/${match[1].toLowerCase()}` : undefined;
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}K`;
  }
  return `${Math.round(tokens)}`;
}

export function formatSlashNotice(
  command: string,
  opts: {
    stopReason?: string;
    usageBefore?: number;
    usageAfter?: number;
    error?: string;
  },
): { text: string; tone: NoticeTone } {
  if (opts.error) {
    return { text: `${command} failed: ${opts.error}`, tone: "error" };
  }
  if (opts.stopReason === "cancelled") {
    return { text: `${command} cancelled`, tone: "success" };
  }
  if (command === "/compact") {
    const { usageBefore, usageAfter } = opts;
    const hasBefore = usageBefore !== undefined && Number.isFinite(usageBefore);
    const hasAfter = usageAfter !== undefined && Number.isFinite(usageAfter);
    if (hasBefore && hasAfter && usageAfter < usageBefore) {
      return {
        text: `Context compacted (${formatTokens(usageBefore)} → ${formatTokens(usageAfter)})`,
        tone: "success",
      };
    }
    if (usageBefore === undefined && hasAfter) {
      return {
        text: `Context compacted (${formatTokens(usageAfter)})`,
        tone: "success",
      };
    }
    return { text: "Context compacted", tone: "success" };
  }
  return { text: `${command} completed`, tone: "success" };
}

function isEmptyAssistant(msg: ChatMessage): boolean {
  return (
    !msg.text.trim() &&
    !msg.thoughts?.trim() &&
    (!msg.tools || msg.tools.length === 0) &&
    (!msg.images || msg.images.length === 0)
  );
}

function deriveTitle(text: string): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (!singleLine) {
    return "New Session";
  }
  return singleLine.length > 48 ? `${singleLine.slice(0, 48)}…` : singleLine;
}

function extractSelection(editor: vscode.TextEditor): SelectionContext | null {
  const { document, selection } = editor;
  if (
    selection.isEmpty ||
    (document.uri.scheme !== "file" && document.uri.scheme !== "untitled")
  ) {
    return null;
  }
  const startLine = selection.start.line + 1;
  let endLine = selection.end.line + 1;
  if (selection.end.character === 0 && selection.end.line > selection.start.line) {
    endLine = selection.end.line;
  }
  const rawText = document.getText(selection);
  const text =
    Buffer.byteLength(rawText, "utf8") > MAX_SELECTION_BYTES
      ? Buffer.from(rawText, "utf8").subarray(0, MAX_SELECTION_BYTES).toString("utf8")
      : rawText;
  const filePath = document.uri.fsPath || document.fileName;
  return {
    filePath,
    fileName: basename(filePath) || "untitled",
    startLine,
    endLine,
    lineCount: Math.max(1, endLine - startLine + 1),
    text,
    languageId: document.languageId,
  };
}

interface OpenTabOptions {
  viewColumn?: vscode.ViewColumn;
  preserveFocus?: boolean;
}

export class ChatController implements vscode.Disposable {
  private readonly extensionUri: vscode.Uri;
  private readonly acp: AcpClient;
  private readonly diffProvider: DiffContentProvider;
  private readonly sidebar: ChatSidebarBridge;
  private readonly output?: vscode.OutputChannel;
  private readonly onRestartServer?: () => Promise<void>;
  private readonly auth?: AuthManager;
  private readonly recovery: RecoveryStore;
  private readonly openTabs: OpenTabStore;
  private readonly tabs = new Map<string, ChatTab>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly unsubscribes: Array<() => void> = [];
  private shuttingDown = false;
  private pendingCounter = 0;
  private revivedPanelCount = 0;
  private orphanRecoveryTimer: ReturnType<typeof setTimeout> | undefined;
  private lastFocusedSessionId?: string;
  private lastTextEditor?: vscode.TextEditor;
  private currentSelection: SelectionContext | null = null;
  private remoteControlActive = false;
  private remoteSyncTimer?: NodeJS.Timeout;
  private remoteProbeTimer?: NodeJS.Timeout;
  private remoteSyncInFlight = false;
  private remoteProbeInFlight = false;
  private lastRemoteProbeAt = 0;

  constructor(
    extensionUri: vscode.Uri,
    acp: AcpClient,
    diffProvider: DiffContentProvider,
    sidebar: ChatSidebarBridge,
    output?: vscode.OutputChannel,
    onRestartServer?: () => Promise<void>,
    workspaceState?: vscode.Memento,
    auth?: AuthManager,
  ) {
    this.extensionUri = extensionUri;
    this.acp = acp;
    this.diffProvider = diffProvider;
    this.sidebar = sidebar;
    this.output = output;
    this.onRestartServer = onRestartServer;
    this.auth = auth;
    this.recovery = new RecoveryStore(workspaceState);
    this.openTabs = new OpenTabStore(workspaceState);

    const initialEditor = vscode.window.activeTextEditor;
    if (initialEditor) {
      this.lastTextEditor = initialEditor;
      this.currentSelection = extractSelection(initialEditor);
    }

    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (!editor) {
          return;
        }
        this.lastTextEditor = editor;
        this.updateSelection(extractSelection(editor));
      }),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        this.lastTextEditor = event.textEditor;
        this.updateSelection(extractSelection(event.textEditor));
      }),
      vscode.window.onDidChangeWindowState((state) => {
        if (!state.focused) {
          return;
        }
        if (this.remoteControlActive) {
          void this.syncRemoteTabs();
        } else {
          void this.probeRemoteControlStatus();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("agyCode.queueBehavior")) {
          this.syncQueueBehavior();
        }
      }),
    );

    this.unsubscribes.push(
      this.acp.onUpdate((event) => this.handleSessionUpdate(event)),
      this.acp.onPermission((req) => {
        void this.handlePermissionRequest(req);
      }),
      this.acp.onElicitation((req) => {
        this.handleElicitationRequest(req);
      }),
    );

    if (typeof this.acp.onStatus === "function") {
      this.unsubscribes.push(
        this.acp.onStatus((status, message) => {
          this.handleAcpStatus(status, message);
        }),
      );
    }

    if (this.auth) {
      this.unsubscribes.push(
        this.auth.onDidChangeState((authState) => {
          this.broadcastAuthState(authState);
        }),
      );
    }

    void this.probeRemoteControlStatus(true);
  }

  dispose(): void {
    this.shuttingDown = true;
    this.remoteControlActive = false;
    if (this.remoteSyncTimer) {
      clearInterval(this.remoteSyncTimer);
      this.remoteSyncTimer = undefined;
    }
    if (this.remoteProbeTimer) {
      clearInterval(this.remoteProbeTimer);
      this.remoteProbeTimer = undefined;
    }
    if (this.orphanRecoveryTimer) {
      clearTimeout(this.orphanRecoveryTimer);
      this.orphanRecoveryTimer = undefined;
    }
    for (const unsub of this.unsubscribes) {
      unsub();
    }
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    for (const tab of this.tabs.values()) {
      this.clearRemoteTurn(tab);
      tab.panel.dispose();
    }
    this.tabs.clear();
  }

  focusSession(sessionId?: string): boolean {
    const trimmed = sessionId?.trim();
    const findOpenTab = (id: string): ChatTab | undefined => {
      const tab = this.tabs.get(id);
      return tab && !tab.disposed ? tab : undefined;
    };
    const target =
      (trimmed ? findOpenTab(trimmed) : undefined) ??
      Array.from(this.tabs.values()).find((t) => !t.disposed && t.panel.active) ??
      (this.lastFocusedSessionId
        ? findOpenTab(this.lastFocusedSessionId)
        : undefined) ??
      Array.from(this.tabs.values()).find((t) => !t.disposed);
    if (!target) {
      return false;
    }
    target.panel.reveal(
      target.panel.viewColumn ?? vscode.ViewColumn.Active,
      false,
    );
    target.unread = false;
    this.syncTabIcon(target);
    this.lastFocusedSessionId = target.state.sessionId;
    if (target.persisted && !target.state.sessionId.startsWith("pending-")) {
      this.sidebar.setActiveSession(target.state.sessionId);
    }
    this.post(target, { type: "focusComposer" });
    return true;
  }

  recoverOrphanedTabs(delayMs = 250): void {
    if (findChatWebviewTabs(vscode.window.tabGroups?.all ?? []).length === 0) {
      return;
    }
    if (this.orphanRecoveryTimer) {
      clearTimeout(this.orphanRecoveryTimer);
    }
    this.orphanRecoveryTimer = setTimeout(() => {
      this.orphanRecoveryTimer = undefined;
      void this.replaceOrphanedTabs();
    }, delayMs);
  }

  private async replaceOrphanedTabs(): Promise<void> {
    if (
      this.shuttingDown ||
      this.revivedPanelCount > 0 ||
      this.tabs.size > 0
    ) {
      return;
    }
    const stillOpen = findChatWebviewTabs(vscode.window.tabGroups?.all ?? []);
    if (stillOpen.length === 0) {
      return;
    }

    const activeOrphan = stillOpen.find((tab) => tab.isActive);
    const hadActive = Boolean(activeOrphan);
    const fallbackColumn = (activeOrphan ?? stillOpen[0]).group.viewColumn;

    try {
      await vscode.window.tabGroups.close(stillOpen, true);
    } catch (err) {
      this.output?.appendLine(
        `[warn] Failed to close orphaned chat tabs: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    if (this.shuttingDown) {
      return;
    }

    const saved = this.openTabs.list();
    if (saved.length > 0) {
      const seen = new Set<string>();
      const unique: OpenTabRecord[] = [];
      for (const record of saved) {
        if (seen.has(record.sessionId)) {
          continue;
        }
        seen.add(record.sessionId);
        unique.push(record);
      }
      await Promise.allSettled(
        unique.map((record) =>
          this.openExistingSession(record.sessionId, record.title, record.cwd, {
            viewColumn: record.viewColumn as vscode.ViewColumn | undefined,
            preserveFocus: !record.active,
          }),
        ),
      );
      return;
    }

    await this.openNewSession({
      viewColumn: fallbackColumn,
      preserveFocus: !hadActive,
    });
  }

  private syncOpenTabs(): void {
    if (this.shuttingDown) {
      return;
    }
    const records: OpenTabRecord[] = [];
    for (const tab of this.tabs.values()) {
      if (
        tab.disposed ||
        !tab.persisted ||
        tab.state.sessionId.startsWith("pending-")
      ) {
        continue;
      }
      records.push({
        sessionId: tab.state.sessionId,
        title: tab.state.title,
        cwd: tab.state.cwd,
        viewColumn: tab.panel.viewColumn,
        active: tab.panel.active,
      });
    }
    void this.openTabs.save(records);
  }

  async openNewSession(options?: OpenTabOptions): Promise<void> {
    const cwd = this.resolveDefaultCwd();
    const pendingId = `pending-${++this.pendingCounter}`;
    const tab = this.createTab(
      pendingId,
      "New Session",
      cwd,
      false,
      false,
      options,
    );
    tab.shouldFocusComposer = !options?.preserveFocus;
    this.tabs.set(pendingId, tab);
    await this.initNewTab(tab, pendingId);
  }

  async openExistingSession(
    sessionId: string,
    title?: string,
    cwd?: string,
    options?: OpenTabOptions,
  ): Promise<void> {
    const existing = this.tabs.get(sessionId);
    if (existing) {
      if (!options?.preserveFocus) {
        existing.panel.reveal(
          options?.viewColumn ??
            existing.panel.viewColumn ??
            vscode.ViewColumn.Active,
          false,
        );
        existing.unread = false;
        this.syncTabIcon(existing);
        this.lastFocusedSessionId = sessionId;
        this.sidebar.setActiveSession(sessionId);
        this.post(existing, { type: "focusComposer" });
      }
      return;
    }

    const sessionCwd = cwd || this.resolveDefaultCwd();
    const initialTitle =
      this.sidebar.getCustomTitle(sessionId) ?? (title || "Agy Code");
    const tab = this.createTab(
      sessionId,
      initialTitle,
      sessionCwd,
      true,
      true,
      options,
    );
    tab.shouldFocusComposer = !options?.preserveFocus;
    this.tabs.set(sessionId, tab);
    this.syncOpenTabs();
    await this.loadExistingTab(tab);
  }

  async deserializePanel(
    panel: vscode.WebviewPanel,
    savedState: unknown,
  ): Promise<void> {
    this.revivedPanelCount += 1;
    const saved =
      savedState && typeof savedState === "object"
        ? (savedState as PersistedWebviewState)
        : undefined;
    const sessionId =
      typeof saved?.sessionId === "string" ? saved.sessionId.trim() : "";
    const cwd =
      (typeof saved?.cwd === "string" && saved.cwd.trim()) ||
      this.resolveDefaultCwd();

    if (sessionId && !sessionId.startsWith("pending-")) {
      if (this.tabs.has(sessionId)) {
        panel.dispose();
        return;
      }
      const title =
        this.sidebar.getCustomTitle(sessionId) ??
        ((typeof saved?.title === "string" && saved.title.trim()) ||
          "Agy Code");
      const tab = this.attachTab(panel, sessionId, title, cwd, true, true);
      this.tabs.set(sessionId, tab);
      this.syncOpenTabs();
      void this.loadExistingTab(tab);
      return;
    }

    const pendingId = `pending-${++this.pendingCounter}`;
    const tab = this.attachTab(panel, pendingId, "New Session", cwd, false, false);
    this.tabs.set(pendingId, tab);
    void this.initNewTab(tab, pendingId);
  }

  private async initNewTab(tab: ChatTab, pendingId: string): Promise<void> {
    tab.initFailed = false;
    try {
      const created = await this.acp.newSession(tab.state.cwd);
      if (tab.disposed) {
        if (!this.shuttingDown) {
          this.sidebar.discardSession(created.sessionId);
        }
        return;
      }
      this.tabs.delete(pendingId);
      tab.state.sessionId = created.sessionId;
      tab.visibleMessageWindow = INITIAL_MESSAGE_WINDOW;
      tab.needsReload = false;
      tab.cancelledTurnToken = undefined;
      this.clearRemoteTurn(tab);
      tab.state.error = undefined;
      tab.state.configOptions = withBypassConfigOptions(created.configOptions);
      tab.state.modes = withBypassMode(created.modes);
      tab.state.currentModeId = created.currentModeId;
      this.tabs.set(created.sessionId, tab);

      await this.applyDefaultMode(tab);
      if (tab.disposed) {
        return;
      }

      if (this.lastFocusedSessionId === pendingId || tab.panel.active) {
        this.lastFocusedSessionId = created.sessionId;
      }
      this.sidebar.markDraft(created.sessionId);
      this.syncTabIcon(tab);
      if (tab.panel.active) {
        this.sidebar.setActiveSession(undefined);
      }
      this.post(tab, { type: "init", state: tab.state });
      if (tab.shouldFocusComposer && tab.panel.active && tab.ready) {
        tab.shouldFocusComposer = false;
        this.post(tab, { type: "focusComposer" });
      }
      void this.drainQueue(tab);
    } catch (err) {
      if (tab.disposed) {
        return;
      }
      tab.initFailed = true;
      const message = err instanceof Error ? err.message : String(err);
      if (this.auth && isAuthRequiredError(err)) {
        tab.state.error = undefined;
        this.post(tab, { type: "init", state: tab.state });
        this.auth.markRequired(message);
        this.post(tab, { type: "authState", auth: this.auth.getState() });
        return;
      }
      tab.state.error = message;
      this.post(tab, { type: "init", state: tab.state });
      this.post(tab, { type: "error", message });
    }
  }

  private async loadExistingTab(tab: ChatTab): Promise<void> {
    const sessionId = tab.state.sessionId;
    tab.initFailed = false;
    tab.lastSyncedUpdatedAt = undefined;
    tab.visibleMessageWindow = INITIAL_MESSAGE_WINDOW;
    try {
      const loaded = await this.acp.loadSession(sessionId, tab.state.cwd);
      if (tab.disposed) {
        return;
      }
      tab.replayMode = false;
      tab.needsReload = false;
      tab.cancelledTurnToken = undefined;
      this.clearRemoteTurn(tab);
      this.finishStreaming(tab);
      tab.activeAssistantId = undefined;
      tab.lastSyncedUpdatedAt ??= this.sidebar.getSessionUpdatedAt(sessionId);

      if (loaded.configOptions.length > 0) {
        tab.state.configOptions = withBypassConfigOptions(loaded.configOptions);
      }
      if (loaded.modes.length > 0) {
        tab.state.modes = withBypassMode(loaded.modes);
      }
      if (loaded.currentModeId) {
        tab.state.currentModeId = loaded.currentModeId;
      }
      await this.applyDefaultMode(tab);
      if (tab.disposed) {
        return;
      }

      const interrupted = this.recovery.consume(sessionId);
      if (interrupted) {
        if (interrupted.queued.length > 0) {
          const seen = new Set(interrupted.queued.map((q) => q.id));
          tab.state.queued = [
            ...interrupted.queued,
            ...tab.state.queued.filter((q) => !seen.has(q.id)),
          ];
        }
        if (interrupted.running) {
          tab.state.messages.push({
            id: randomUUID(),
            role: "notice",
            tone: "success",
            text: "Generation interrupted by reload",
            action: { id: "continue", label: "Continue" },
            timestamp: Date.now(),
          });
        }
      }

      tab.state.loading = false;
      if (interrupted || tab.state.queued.length > 0) {
        this.syncRecovery(tab);
      }

      if (tab.panel.active) {
        this.sidebar.setActiveSession(sessionId);
      }
      this.syncOpenTabs();
      this.post(tab, { type: "init", state: tab.state });
      if (tab.shouldFocusComposer && tab.panel.active && tab.ready) {
        tab.shouldFocusComposer = false;
        this.post(tab, { type: "focusComposer" });
      }
      if (!interrupted?.running) {
        void this.drainQueue(tab);
      }
    } catch (err) {
      if (tab.disposed) {
        return;
      }
      tab.initFailed = true;
      tab.replayMode = false;
      tab.state.loading = false;
      const message = err instanceof Error ? err.message : String(err);
      if (this.auth && isAuthRequiredError(err)) {
        tab.state.error = undefined;
        this.post(tab, { type: "state", state: tab.state });
        this.auth.markRequired(message);
        this.post(tab, { type: "authState", auth: this.auth.getState() });
        return;
      }
      tab.state.error = message;
      this.post(tab, { type: "state", state: tab.state });
      this.post(tab, { type: "error", message });
    } finally {
      tab.replayMode = false;
      tab.state.loading = false;
    }
  }

  private syncRecovery(tab: ChatTab): void {
    const id = tab.state.sessionId;
    if (!id || id.startsWith("pending-") || tab.replayMode || tab.state.loading) {
      return;
    }
    if (tab.state.running || tab.state.queued.length > 0) {
      void this.recovery.save(id, {
        running: tab.state.running,
        queued: tab.state.queued,
        updatedAt: Date.now(),
      });
    } else {
      void this.recovery.clear(id);
    }
  }

  private finishStreaming(
    tab: ChatTab,
    unfinishedToolStatus: "completed" | "failed" = "failed",
    now = Date.now(),
  ): boolean {
    return this.finishMessages(tab.state.messages, unfinishedToolStatus, now);
  }

  private finishMessages(
    messages: ChatMessage[],
    unfinishedToolStatus: "completed" | "failed" = "failed",
    now = Date.now(),
  ): boolean {
    let changed = false;
    for (const msg of messages) {
      if (msg.streaming) {
        msg.streaming = false;
      }
      const lastPart = msg.parts?.at(-1);
      const hadOpenThought =
        lastPart?.type === "thought" &&
        lastPart.startedAt !== undefined &&
        lastPart.durationMs === undefined;
      finishActiveThought(msg, now);
      if (hadOpenThought) {
        changed = true;
      }
      if (msg.tools) {
        for (const tool of msg.tools) {
          if (tool.status === "pending" || tool.status === "in_progress") {
            tool.status = unfinishedToolStatus;
            changed = true;
          }
        }
      }
    }
    return changed;
  }

  private setRemoteControlActive(active: boolean): void {
    if (this.shuttingDown) {
      return;
    }
    this.remoteControlActive = active;
    if (active) {
      if (this.remoteProbeTimer) {
        clearInterval(this.remoteProbeTimer);
        this.remoteProbeTimer = undefined;
      }
      if (!this.remoteSyncTimer) {
        this.remoteSyncTimer = setInterval(() => {
          void this.syncRemoteTabs();
        }, REMOTE_SYNC_INTERVAL_MS);
        this.remoteSyncTimer.unref?.();
      }
    } else {
      if (this.remoteSyncTimer) {
        clearInterval(this.remoteSyncTimer);
        this.remoteSyncTimer = undefined;
      }
      if (this.remoteProbeTimer) {
        clearInterval(this.remoteProbeTimer);
      }
      this.remoteProbeTimer = setInterval(() => {
        if (vscode.window.state?.focused) {
          void this.probeRemoteControlStatus();
        }
      }, REMOTE_PROBE_INTERVAL_MS);
      this.remoteProbeTimer.unref?.();
    }
  }

  private async probeRemoteControlStatus(force = false): Promise<void> {
    if (this.shuttingDown || this.remoteProbeInFlight) {
      return;
    }
    const now = Date.now();
    if (!force && now - this.lastRemoteProbeAt < REMOTE_PROBE_THROTTLE_MS) {
      return;
    }
    this.lastRemoteProbeAt = now;
    this.remoteProbeInFlight = true;
    try {
      const status = await getRemoteControlStatus(this.output);
      if (!this.shuttingDown) {
        const wasActive = this.remoteControlActive;
        this.setRemoteControlActive(status.running);
        if (!wasActive && status.running) {
          void this.syncRemoteTabs();
        }
      }
    } catch {
      return;
    } finally {
      this.remoteProbeInFlight = false;
    }
  }

  private clearRemoteTurn(tab: ChatTab): void {
    if (tab.remoteIdleTimer) {
      clearTimeout(tab.remoteIdleTimer);
      tab.remoteIdleTimer = undefined;
    }
    tab.remoteTurnActive = false;
  }

  private markRemoteTurnActivity(tab: ChatTab): void {
    if (tab.disposed) {
      return;
    }
    const wasActive = tab.remoteTurnActive;
    tab.remoteTurnActive = true;
    if (tab.remoteIdleTimer) {
      clearTimeout(tab.remoteIdleTimer);
    }
    tab.remoteIdleTimer = setTimeout(() => {
      tab.remoteIdleTimer = undefined;
      this.settleRemoteTurn(tab);
    }, REMOTE_TURN_IDLE_MS);
    tab.remoteIdleTimer.unref?.();
    if (!wasActive) {
      this.syncTabIcon(tab);
    }
  }

  private settleRemoteTurn(tab: ChatTab): void {
    if (tab.disposed || tab.state.running || !tab.remoteTurnActive) {
      return;
    }
    if (tab.pendingPermissions.size > 0 || tab.pendingElicitations.size > 0) {
      return;
    }
    tab.remoteTurnActive = false;
    const activeId = tab.activeAssistantId;
    this.finishStreaming(tab, "completed");
    tab.activeAssistantId = undefined;
    if (!tab.panel.active) {
      tab.unread = true;
    }
    this.syncTabIcon(tab);
    this.post(tab, {
      type: "turnDone",
      messageId: activeId,
      stopReason: "end_turn",
    });
    this.post(tab, { type: "state", state: tab.state });
  }

  private abortQuietRefresh(tab: ChatTab): void {
    if (!tab.refreshing && !tab.refreshBuffer) {
      return;
    }
    tab.refreshing = false;
    tab.refreshBuffer = undefined;
    tab.refreshAssistantId = undefined;
    tab.turnToken += 1;
  }

  private async syncRemoteTabs(): Promise<void> {
    if (
      this.shuttingDown ||
      !this.remoteControlActive ||
      this.remoteSyncInFlight ||
      !vscode.window.state?.focused
    ) {
      return;
    }

    const eligibleByCwd = new Map<string, ChatTab[]>();
    for (const tab of this.tabs.values()) {
      if (
        !canQuietRefreshTab({
          disposed: tab.disposed,
          visible: tab.panel.visible,
          replayMode: tab.replayMode,
          refreshing: tab.refreshing,
          remoteTurnActive: tab.remoteTurnActive,
          state: tab.state,
        })
      ) {
        continue;
      }
      const list = eligibleByCwd.get(tab.state.cwd);
      if (list) {
        list.push(tab);
      } else {
        eligibleByCwd.set(tab.state.cwd, [tab]);
      }
    }

    const workspaceCwd = getWorkspaceCwd() ?? homedir();
    const cwds = new Set<string>(eligibleByCwd.keys());
    if (this.tabs.size > 0) {
      cwds.add(workspaceCwd);
    }
    if (cwds.size === 0) {
      return;
    }

    this.remoteSyncInFlight = true;
    try {
      for (const cwd of cwds) {
        if (this.shuttingDown || !this.remoteControlActive) {
          return;
        }
        let sessions: SessionSummary[];
        try {
          sessions = await this.acp.listSessions(cwd);
        } catch {
          continue;
        }
        if (this.shuttingDown || !this.remoteControlActive) {
          return;
        }
        if (cwd === workspaceCwd) {
          this.sidebar.applyServerSessions(sessions);
        }
        const tabs = eligibleByCwd.get(cwd);
        if (!tabs || tabs.length === 0) {
          continue;
        }
        const byId = new Map<string, SessionSummary>();
        for (const session of sessions) {
          byId.set(session.sessionId, session);
        }
        for (const tab of tabs) {
          if (this.shuttingDown || !this.remoteControlActive) {
            return;
          }
          const remote = byId.get(tab.state.sessionId);
          if (!remote?.updatedAt) {
            continue;
          }
          if (!tab.lastSyncedUpdatedAt) {
            tab.lastSyncedUpdatedAt = remote.updatedAt;
            continue;
          }
          if (shouldSyncSession(remote.updatedAt, tab.lastSyncedUpdatedAt)) {
            await this.refreshTabQuietly(tab, remote.updatedAt);
          }
        }
      }
    } finally {
      this.remoteSyncInFlight = false;
    }
  }

  private async refreshTabQuietly(
    tab: ChatTab,
    remoteUpdatedAt: string,
  ): Promise<void> {
    if (
      !canQuietRefreshTab({
        disposed: tab.disposed,
        visible: tab.panel.visible,
        replayMode: tab.replayMode,
        refreshing: tab.refreshing,
        remoteTurnActive: tab.remoteTurnActive,
        state: tab.state,
      })
    ) {
      return;
    }

    const token = tab.turnToken;
    const buffer: ChatMessage[] = [];
    tab.refreshing = true;
    tab.refreshBuffer = buffer;
    tab.refreshAssistantId = undefined;

    try {
      await this.acp.closeSession?.(tab.state.sessionId).catch(() => undefined);
      if (
        this.shuttingDown ||
        tab.disposed ||
        tab.turnToken !== token ||
        tab.refreshBuffer !== buffer ||
        tab.state.running ||
        tab.remoteTurnActive ||
        tab.state.pendingPermission ||
        tab.state.pendingElicitation
      ) {
        return;
      }
      const loaded = await this.acp.loadSession(
        tab.state.sessionId,
        tab.state.cwd,
      );
      if (
        this.shuttingDown ||
        tab.disposed ||
        tab.turnToken !== token ||
        tab.refreshBuffer !== buffer ||
        tab.state.running ||
        tab.remoteTurnActive ||
        tab.state.pendingPermission ||
        tab.state.pendingElicitation
      ) {
        return;
      }
      if (loaded) {
        await this.restoreSessionSettings(tab, loaded);
        if (
          this.shuttingDown ||
          tab.disposed ||
          tab.turnToken !== token ||
          tab.refreshBuffer !== buffer ||
          tab.state.running ||
          tab.remoteTurnActive ||
          tab.state.pendingPermission ||
          tab.state.pendingElicitation
        ) {
          return;
        }
      }
      tab.needsReload = false;
      tab.cancelledTurnToken = undefined;
      this.clearRemoteTurn(tab);
      this.finishMessages(buffer);
      if (buffer.length > 0) {
        const changed =
          messagesDigest(buffer) !== messagesDigest(tab.state.messages);
        tab.lastSyncedUpdatedAt = remoteUpdatedAt;
        if (changed) {
          const prevTotal = tab.state.messages.length;
          tab.state.messages = buffer;
          if (buffer.length > prevTotal) {
            this.noteMessagesAppended(tab, buffer.length - prevTotal);
          }
          tab.refreshBuffer = undefined;
          this.post(tab, { type: "state", state: tab.state });
        }
      }
    } catch {
      return;
    } finally {
      if (tab.refreshBuffer === buffer) {
        tab.refreshBuffer = undefined;
        tab.refreshAssistantId = undefined;
        tab.refreshing = false;
      } else if (!tab.refreshBuffer) {
        tab.refreshing = false;
      }
      if (
        !tab.disposed &&
        !tab.state.running &&
        !tab.refreshing &&
        tab.state.queued.length > 0
      ) {
        void this.drainQueue(tab);
      }
    }
  }

  private clearNoticeActions(tab: ChatTab): void {
    for (const msg of tab.state.messages) {
      if (msg.role === "notice" && msg.action) {
        msg.action = undefined;
      }
    }
  }

  async toggleFocus(): Promise<void> {
    const activeTab = Array.from(this.tabs.values()).find((t) => t.panel.active);
    if (activeTab) {
      if (this.lastTextEditor && !this.lastTextEditor.document.isClosed) {
        await vscode.window.showTextDocument(this.lastTextEditor.document, {
          viewColumn: this.lastTextEditor.viewColumn,
          preserveFocus: false,
        });
        return;
      }
      await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
      return;
    }

    const target =
      (this.lastFocusedSessionId
        ? this.tabs.get(this.lastFocusedSessionId)
        : undefined) ?? Array.from(this.tabs.values()).at(-1);

    if (target) {
      target.panel.reveal(target.panel.viewColumn ?? vscode.ViewColumn.Active);
      target.unread = false;
      this.syncTabIcon(target);
      this.post(target, { type: "focusComposer" });
      return;
    }

    await this.openNewSession();
  }

  renameTab(sessionId: string, title: string): void {
    const tab = this.tabs.get(sessionId);
    if (!tab || !title) {
      return;
    }
    tab.state.title = title;
    tab.panel.title = title;
    this.syncOpenTabs();
    this.post(tab, { type: "state", state: tab.state });
  }

  syncTabTitles(): void {
    let changed = false;
    for (const [sessionId, tab] of this.tabs) {
      const customTitle = this.sidebar.getCustomTitle(sessionId);
      if (customTitle && customTitle !== tab.state.title) {
        tab.state.title = customTitle;
        tab.panel.title = customTitle;
        changed = true;
        this.post(tab, { type: "state", state: tab.state });
      }
    }
    if (changed) {
      this.syncOpenTabs();
    }
  }

  closeTab(sessionId: string): void {
    const tab = this.tabs.get(sessionId);
    tab?.panel.dispose();
  }

  async openLoginPrompt(): Promise<void> {
    this.auth?.openLoginPrompt();
    const target =
      Array.from(this.tabs.values()).find((t) => !t.disposed && t.panel.active) ??
      (this.lastFocusedSessionId
        ? this.tabs.get(this.lastFocusedSessionId)
        : undefined) ??
      Array.from(this.tabs.values()).find((t) => !t.disposed);
    if (target) {
      target.panel.reveal(
        target.panel.viewColumn ?? vscode.ViewColumn.Active,
        false,
      );
      if (this.auth) {
        this.post(target, { type: "authState", auth: this.auth.getState() });
      }
      return;
    }
    await this.openNewSession();
  }

  async handleAuthRecovered(): Promise<void> {
    const recoveries: Promise<void>[] = [];
    for (const tab of Array.from(this.tabs.values())) {
      if (tab.disposed) {
        continue;
      }
      const needsRecovery = tab.initFailed || Boolean(tab.state.error);
      if (!needsRecovery) {
        continue;
      }
      tab.state.error = undefined;
      if (tab.initFailed) {
        tab.initFailed = false;
        if (tab.state.sessionId.startsWith("pending-")) {
          recoveries.push(this.initNewTab(tab, tab.state.sessionId));
        } else {
          tab.replayMode = true;
          tab.state.loading = true;
          this.post(tab, { type: "state", state: tab.state });
          recoveries.push(this.loadExistingTab(tab));
        }
      } else {
        this.post(tab, { type: "state", state: tab.state });
      }
    }
    await Promise.allSettled(recoveries);
  }

  private broadcastAuthState(auth: AuthUiState): void {
    for (const tab of this.tabs.values()) {
      this.post(tab, { type: "authState", auth });
    }
  }

  private hasAutoMode(tab: ChatTab): boolean {
    return (
      tab.state.modes.some((mode) => mode.id === "auto") ||
      tab.state.configOptions.some(
        (opt) =>
          isModeConfigOption(opt) &&
          opt.options.some((choice) => choice.value === "auto"),
      )
    );
  }

  private resolvePendingWithAllow(tab: ChatTab): void {
    let resolvedAny = false;
    for (const [requestId, entry] of Array.from(tab.pendingPermissions.entries())) {
      const option = pickAllowOption(entry.prompt.options);
      if (!option) {
        continue;
      }
      resolvedAny = true;
      tab.pendingPermissions.delete(requestId);
      if (tab.state.pendingPermission?.requestId === requestId) {
        tab.state.pendingPermission =
          tab.pendingPermissions.values().next().value?.prompt;
      }
      entry.resolve({ outcome: "selected", optionId: option.optionId });
      this.post(tab, { type: "permissionResolved", requestId });
    }
    if (resolvedAny) {
      this.syncTabIcon(tab);
    }
  }

  private async enableBypassMode(tab: ChatTab, notify: boolean): Promise<void> {
    const previousMode = tab.state.currentModeId;
    tab.state.currentModeId = BYPASS_MODE_ID;
    tab.state.configOptions = setModeConfigValue(
      tab.state.configOptions,
      BYPASS_MODE_ID,
    );
    this.resolvePendingWithAllow(tab);
    if (
      previousMode !== "auto" &&
      previousMode !== BYPASS_MODE_ID &&
      this.hasAutoMode(tab)
    ) {
      try {
        await this.acp.setMode(tab.state.sessionId, "auto");
      } catch {
        this.output?.appendLine(
          "[warn] Failed to switch underlying ACP mode to auto for bypass mode",
        );
      }
    }
    if (tab.disposed) {
      return;
    }
    this.resolvePendingWithAllow(tab);
    if (notify) {
      this.post(tab, { type: "state", state: tab.state });
    }
  }

  private async applyDefaultMode(tab: ChatTab): Promise<void> {
    const defaultMode =
      vscode.workspace.getConfiguration("agyCode").get<string>("defaultMode") ||
      "auto";
    if (defaultMode === tab.state.currentModeId) {
      return;
    }
    if (defaultMode === BYPASS_MODE_ID) {
      const supportsBypass =
        tab.state.modes.some((mode) => mode.id === BYPASS_MODE_ID) ||
        tab.state.configOptions.some(
          (opt) =>
            isModeConfigOption(opt) &&
            opt.options.some((choice) => choice.value === BYPASS_MODE_ID),
        );
      if (!supportsBypass) {
        return;
      }
      await this.enableBypassMode(tab, false);
      return;
    }
    if (!tab.state.modes.some((mode) => mode.id === defaultMode)) {
      return;
    }
    const previousMode = tab.state.currentModeId;
    try {
      await this.acp.setMode(tab.state.sessionId, defaultMode);
      tab.state.currentModeId = defaultMode;
      tab.state.configOptions = setModeConfigValue(
        tab.state.configOptions,
        defaultMode,
      );
    } catch {
      tab.state.currentModeId = previousMode;
    }
  }

  private resolveDefaultCwd(): string {
    const workspaceCwd = getWorkspaceCwd();
    if (workspaceCwd) {
      return workspaceCwd;
    }
    const activeFile = vscode.window.activeTextEditor?.document.uri.fsPath;
    if (activeFile) {
      return dirname(activeFile);
    }
    return homedir();
  }

  private createTab(
    sessionId: string,
    title: string,
    cwd: string,
    replayMode: boolean,
    persisted: boolean,
    options?: OpenTabOptions,
  ): ChatTab {
    const panel = vscode.window.createWebviewPanel(
      CHAT_VIEW_TYPE,
      title,
      {
        viewColumn: options?.viewColumn ?? vscode.ViewColumn.Active,
        preserveFocus: options?.preserveFocus ?? false,
      },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
          vscode.Uri.joinPath(this.extensionUri, "media"),
        ],
      },
    );
    return this.attachTab(panel, sessionId, title, cwd, replayMode, persisted);
  }

  private attachTab(
    panel: vscode.WebviewPanel,
    sessionId: string,
    title: string,
    cwd: string,
    replayMode: boolean,
    persisted: boolean,
  ): ChatTab {
    panel.title = title;
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
        vscode.Uri.joinPath(this.extensionUri, "media"),
      ],
    };
    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      "chat",
      title,
    );

    const tab: ChatTab = {
      panel,
      state: {
        sessionId,
        title,
        cwd,
        messages: [],
        queued: [],
        queueBehavior: readQueueBehavior(),
        running: false,
        loading: replayMode,
        revealLabel: getRevealLabel(),
        configOptions: [],
        modes: [],
        currentModeId: "",
        commands: [],
        selection: this.currentSelection ?? undefined,
      },
      ready: false,
      disposed: false,
      shouldFocusComposer: false,
      replayMode,
      persisted,
      initFailed: false,
      turnToken: 0,
      cancelEpoch: 0,
      pendingDispatches: 0,
      dispatchLock: Promise.resolve(),
      refreshing: false,
      remoteTurnActive: false,
      lastVisible: panel.visible,
      needsReload: false,
      pendingPermissions: new Map(),
      pendingElicitations: new Map(),
      visibleMessageWindow: INITIAL_MESSAGE_WINDOW,
    };

    this.syncTabIcon(tab);

    if (panel.active || !this.lastFocusedSessionId) {
      this.lastFocusedSessionId = sessionId;
    }

    panel.webview.onDidReceiveMessage((msg: ChatToHostMessage) => {
      void this.handleWebviewMessage(tab, msg);
    });

    panel.onDidChangeViewState((event) => {
      const nowVisible = event.webviewPanel.visible;
      const becameVisible = nowVisible && !tab.lastVisible;
      tab.lastVisible = nowVisible;
      if (event.webviewPanel.active) {
        tab.unread = false;
        this.syncTabIcon(tab);
        this.lastFocusedSessionId = tab.state.sessionId;
        if (tab.persisted && !tab.state.sessionId.startsWith("pending-")) {
          this.sidebar.setActiveSession(tab.state.sessionId);
        } else {
          this.sidebar.setActiveSession(undefined);
        }
      }
      if (becameVisible) {
        if (this.remoteControlActive) {
          void this.syncRemoteTabs();
        } else {
          void this.probeRemoteControlStatus();
        }
      }
      this.syncOpenTabs();
    });

    panel.onDidDispose(() => {
      const wasRemoteTurnActive = tab.remoteTurnActive;
      tab.disposed = true;
      this.clearRemoteTurn(tab);
      for (const entry of tab.pendingPermissions.values()) {
        entry.resolve({ outcome: "cancelled" });
      }
      tab.pendingPermissions.clear();
      for (const entry of tab.pendingElicitations.values()) {
        entry.resolve({ action: "cancel" });
      }
      tab.pendingElicitations.clear();
      tab.state.pendingElicitation = undefined;
      if (this.tabs.get(tab.state.sessionId) === tab) {
        this.tabs.delete(tab.state.sessionId);
      }
      if (this.lastFocusedSessionId === tab.state.sessionId) {
        this.lastFocusedSessionId = undefined;
      }
      this.sidebar.setRunning(tab.state.sessionId, false);
      if (
        tab.state.sessionId &&
        !tab.state.sessionId.startsWith("pending-") &&
        !this.tabs.has(tab.state.sessionId)
      ) {
        this.sidebar.setTabStatus?.(tab.state.sessionId, null);
      }
      if (!this.shuttingDown) {
        if (
          (tab.state.running || wasRemoteTurnActive) &&
          !tab.state.sessionId.startsWith("pending-")
        ) {
          this.acp.cancel(tab.state.sessionId);
        }
        void this.recovery.clear(tab.state.sessionId);
        if (!tab.persisted && !tab.state.sessionId.startsWith("pending-")) {
          this.sidebar.discardSession(tab.state.sessionId);
        }
        this.syncOpenTabs();
      }
      const nextActive = Array.from(this.tabs.values()).find((t) => t.panel.active);
      this.sidebar.setActiveSession(
        nextActive?.persisted ? nextActive.state.sessionId : undefined,
      );
    });

    return tab;
  }

  private noteMessagesAppended(tab: ChatTab, count: number): void {
    if (count <= 0) {
      return;
    }
    if (tab.visibleMessageWindow > INITIAL_MESSAGE_WINDOW) {
      tab.visibleMessageWindow += count;
    }
  }

  private handleLoadOlderMessages(
    tab: ChatTab,
    beforeId?: string,
    rawLimit?: number,
  ): void {
    const requested =
      typeof rawLimit === "number" && Number.isFinite(rawLimit)
        ? Math.floor(rawLimit)
        : OLDER_MESSAGES_PAGE_SIZE;
    const limit = Math.max(
      1,
      Math.min(MAX_OLDER_MESSAGES_PAGE_SIZE, requested),
    );
    const all = tab.state.messages;
    const total = all.length;

    let idx = -1;
    if (beforeId) {
      idx = all.findIndex((m) => m.id === beforeId);
    }
    if (idx < 0) {
      idx = Math.max(0, total - tab.visibleMessageWindow);
    }

    const startIdx = Math.max(0, idx - limit);
    const messages = all.slice(startIdx, idx);
    tab.visibleMessageWindow = Math.max(
      tab.visibleMessageWindow,
      total - startIdx,
    );

    this.post(tab, {
      type: "olderMessages",
      messages,
      hasOlderMessages: startIdx > 0,
      totalMessages: total,
    });
  }

  private post(tab: ChatTab, message: HostToChatMessage): void {
    if (tab.disposed || !tab.ready) {
      return;
    }
    if (message.type === "init" || message.type === "state") {
      void tab.panel.webview.postMessage({
        ...message,
        state: buildWindowedState(message.state, tab.visibleMessageWindow),
      });
      return;
    }
    void tab.panel.webview.postMessage(message);
  }

  private updateSelection(selection: SelectionContext | null): void {
    this.currentSelection = selection;
    for (const tab of this.tabs.values()) {
      tab.state.selection = selection ?? undefined;
      this.post(tab, { type: "selectionChanged", selection });
    }
  }

  private syncQueueBehavior(behavior: QueueBehavior = readQueueBehavior()): void {
    for (const tab of this.tabs.values()) {
      if (tab.state.queueBehavior === behavior) {
        continue;
      }
      tab.state.queueBehavior = behavior;
      this.post(tab, { type: "state", state: tab.state });
    }
  }

  private async handleWebviewMessage(
    tab: ChatTab,
    msg: ChatToHostMessage,
  ): Promise<void> {
    switch (msg.type) {
      case "ready":
        tab.ready = true;
        this.post(tab, { type: "init", state: tab.state });
        if (this.auth) {
          this.post(tab, { type: "authState", auth: this.auth.getState() });
        }
        if (tab.shouldFocusComposer) {
          tab.shouldFocusComposer = false;
          this.post(tab, { type: "focusComposer" });
        }
        return;
      case "loadOlderMessages":
        this.handleLoadOlderMessages(tab, msg.beforeId, msg.limit);
        return;
      case "send":
        await this.handleSend(
          tab,
          msg.text,
          msg.attachments,
          msg.selection,
          msg.clientId,
        );
        return;
      case "cancel":
        this.handleCancel(tab);
        return;
      case "setConfig":
        await this.handleSetConfig(tab, msg.configId, msg.value);
        return;
      case "setMode":
        await this.handleSetMode(tab, msg.modeId);
        return;
      case "resolvePermission":
        await this.handleResolvePermission(
          tab,
          msg.requestId,
          msg.optionId,
          msg.cancelled,
          msg.alwaysAllow,
        );
        return;
      case "resolveElicitation":
        this.handleResolveElicitation(
          tab,
          msg.requestId,
          msg.action,
          msg.content,
        );
        return;
      case "pickFiles":
        await this.handlePickFiles(tab, false);
        return;
      case "pickImages":
        await this.handlePickFiles(tab, true);
        return;
      case "attachUris":
        await this.handleAttachUris(tab, msg.uris);
        return;
      case "openFile":
        await this.handleOpenFile(tab, msg.path, msg.line);
        return;
      case "openFileExternal":
        await this.handleOpenFileExternal(tab, msg.path);
        return;
      case "revealFile":
        await this.handleRevealFile(tab, msg.path);
        return;
      case "copyFilePath":
        await vscode.env.clipboard.writeText(
          this.resolveLocalPath(tab, msg.path).path,
        );
        return;
      case "resolveImage":
        await this.handleResolveImage(tab, msg.src, msg.version, msg.epoch);
        return;
      case "openDiff":
        await this.handleOpenDiff(msg.diff);
        return;
      case "newSession":
        await this.openNewSession();
        return;
      case "copyText":
        await vscode.env.clipboard.writeText(msg.text);
        return;
      case "readClipboard": {
        let text = "";
        try {
          text = await vscode.env.clipboard.readText();
        } catch {
          text = "";
        }
        this.post(tab, { type: "clipboardText", text });
        return;
      }
      case "copyImage":
        await this.handleCopyImage(tab, msg.dataUrl, msg.filePath);
        return;
      case "dismissSelection":
        tab.state.selection = undefined;
        this.post(tab, { type: "selectionChanged", selection: null });
        return;
      case "removeQueued":
        this.handleRemoveQueued(tab, msg.id);
        return;
      case "sendQueuedNow":
        await this.handleSendQueuedNow(tab, msg.id);
        return;
      case "noticeAction":
        if (msg.actionId === "continue") {
          for (const item of tab.state.messages) {
            if (item.id === msg.messageId && item.action) {
              item.action = undefined;
            }
          }
          void this.handleSend(
            tab,
            "Continue from where you were interrupted.",
            [],
          );
        }
        return;
      case "loadModal":
        await this.handleLoadModal(tab, msg.kind);
        return;
      case "addPermissionRule":
        await this.runModalTask(tab, "permissions", async () => ({
          kind: "permissions",
          permissions: await addPermissionRule(
            DEFAULT_SETTINGS_PATH,
            msg.bucket,
            msg.rule,
          ),
        }));
        return;
      case "removePermissionRule":
        await this.runModalTask(tab, "permissions", async () => ({
          kind: "permissions",
          permissions: await removePermissionRule(
            DEFAULT_SETTINGS_PATH,
            msg.bucket,
            msg.rule,
          ),
        }));
        return;
      case "setPermissionFlag":
        await this.runModalTask(tab, "permissions", async () => ({
          kind: "permissions",
          permissions: await setPermissionFlag(
            DEFAULT_SETTINGS_PATH,
            msg.flag,
            msg.value,
          ),
        }));
        return;
      case "toggleMcp":
        await this.runModalTask(tab, "mcp", async () => ({
          kind: "mcp",
          servers: await toggleMcpServer(msg.name, msg.enabled, this.output),
          configPath: DEFAULT_MCP_CONFIG_PATH,
        }));
        return;
      case "addMcp":
        await this.runModalTask(tab, "mcp", async () => ({
          kind: "mcp",
          servers: await addMcpServer(
            msg.name,
            msg.transport,
            msg.target,
            msg.args,
            this.output,
          ),
          configPath: DEFAULT_MCP_CONFIG_PATH,
        }));
        return;
      case "removeMcp":
        await this.runModalTask(tab, "mcp", async () => ({
          kind: "mcp",
          servers: await removeMcpServer(msg.name, this.output),
          configPath: DEFAULT_MCP_CONFIG_PATH,
        }));
        return;
      case "togglePlugin":
        await this.runModalTask(tab, "plugins", async () => ({
          kind: "plugins",
          plugins: await togglePlugin(msg.name, msg.enabled, this.output),
        }));
        return;
      case "updateSetting":
        try {
          const settings = await updateExtensionSetting(msg.key, msg.value);
          if (msg.key === "queueBehavior") {
            this.syncQueueBehavior(settings.queueBehavior);
          }
          this.post(tab, {
            type: "modalData",
            data: {
              kind: "settings",
              settings,
              settingsPath: DEFAULT_SETTINGS_PATH,
              mcpConfigPath: DEFAULT_MCP_CONFIG_PATH,
            },
          });
        } catch (err) {
          this.post(tab, {
            type: "modalData",
            data: {
              kind: "settings",
              settings: readExtensionSettings(),
              settingsPath: DEFAULT_SETTINGS_PATH,
              mcpConfigPath: DEFAULT_MCP_CONFIG_PATH,
            },
          });
          const { message, action } = formatSettingUpdateError(err);
          this.post(tab, {
            type: "modalError",
            kind: "settings",
            message,
            ...(action ? { action } : {}),
          });
        }
        return;
      case "startRemote":
        await this.runModalTask(tab, "remote", async () => {
          const data = await startRemoteControl(
            msg.name,
            msg.sessionOnly,
            this.output,
          );
          this.setRemoteControlActive(data.running);
          return { kind: "remote", data };
        });
        return;
      case "restartRemote":
        try {
          const data = await restartRemoteControl(this.output);
          this.lastRemoteProbeAt = Date.now();
          this.setRemoteControlActive(data.running);
          this.post(tab, {
            type: "modalData",
            data: { kind: "remote", data },
          });
          if (data.error) {
            this.post(tab, {
              type: "modalError",
              kind: "remote",
              message: data.error,
            });
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.post(tab, { type: "modalError", kind: "remote", message });
        }
        return;
      case "stopRemote":
        await this.runModalTask(tab, "remote", async () => {
          const data = await stopRemoteControl(this.output);
          this.lastRemoteProbeAt = Date.now();
          this.setRemoteControlActive(data.running);
          return { kind: "remote", data };
        });
        return;
      case "openUrl":
        if (/^https:\/\//i.test(msg.url)) {
          await vscode.env.openExternal(vscode.Uri.parse(msg.url));
        }
        return;
      case "openArtifact":
        await this.handleOpenArtifact(tab, msg.path, msg.mode);
        return;
      case "openVsCodeSettings":
        await vscode.commands.executeCommand(
          "workbench.action.openSettings",
          "@ext:boymep.agy-code",
        );
        return;
      case "reloadWindow":
        void vscode.commands.executeCommand("workbench.action.reloadWindow");
        return;
      case "restartServer":
        try {
          await this.onRestartServer?.();
        } catch (err) {
          this.post(tab, {
            type: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      case "startLogin":
        this.auth?.startLogin(msg.mode);
        return;
      case "submitAuthCode":
        this.auth?.submitCode(msg.code);
        return;
      case "cancelLogin":
        this.auth?.cancelLogin();
        return;
      case "checkAuthStatus":
        await this.auth?.checkStatus();
        return;
    }
  }

  private async runModalTask(
    tab: ChatTab,
    kind: LoadableModalKind,
    loader: () => Promise<ModalData>,
  ): Promise<void> {
    try {
      const data = await loader();
      this.post(tab, { type: "modalData", data });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post(tab, { type: "modalError", kind, message });
    }
  }

  private async handleLoadModal(
    tab: ChatTab,
    kind: LoadableModalKind,
  ): Promise<void> {
    await this.runModalTask(tab, kind, async () => {
      switch (kind) {
        case "permissions":
          return {
            kind: "permissions",
            permissions: await readPermissionsConfig(DEFAULT_SETTINGS_PATH),
          };
        case "mcp":
          return {
            kind: "mcp",
            servers: await listMcpServers(this.output),
            configPath: DEFAULT_MCP_CONFIG_PATH,
          };
        case "plugins":
          return {
            kind: "plugins",
            plugins: await listPlugins(this.output),
          };
        case "usage":
          return {
            kind: "usage",
            groups: await fetchQuota(this.output),
          };
        case "settings":
          return {
            kind: "settings",
            settings: readExtensionSettings(),
            settingsPath: DEFAULT_SETTINGS_PATH,
            mcpConfigPath: DEFAULT_MCP_CONFIG_PATH,
          };
        case "remote": {
          const data = await getRemoteControlStatus(this.output);
          this.setRemoteControlActive(data.running);
          return { kind: "remote", data };
        }
        case "artifact": {
          const result = await listSessionArtifacts(tab.state.sessionId);
          return { kind: "artifact", ...result };
        }
      }
    });
  }

  private handleRemoveQueued(tab: ChatTab, id: string): void {
    const next = tab.state.queued.filter((entry) => entry.id !== id);
    if (next.length !== tab.state.queued.length) {
      tab.state.queued = next;
      this.syncRecovery(tab);
    }
    this.post(tab, { type: "state", state: tab.state });
  }

  private shouldCancelBeforeImmediateSend(tab: ChatTab): boolean {
    return tab.pendingPermissions.size > 0 || tab.pendingElicitations.size > 0;
  }

  private async handleSendQueuedNow(tab: ChatTab, id: string): Promise<void> {
    const idx = tab.state.queued.findIndex((entry) => entry.id === id);
    if (idx < 0) {
      this.post(tab, { type: "state", state: tab.state });
      return;
    }
    const [entry] = tab.state.queued.splice(idx, 1);
    if (tab.state.sessionId.startsWith("pending-")) {
      tab.state.queued.unshift(entry);
      const retryInit = tab.initFailed;
      if (retryInit) {
        tab.initFailed = false;
        tab.state.error = undefined;
      }
      this.syncRecovery(tab);
      this.post(tab, { type: "state", state: tab.state });
      if (retryInit) {
        void this.initNewTab(tab, tab.state.sessionId);
      }
      return;
    }
    if (tab.state.loading || tab.replayMode) {
      tab.state.queued.unshift(entry);
      this.syncRecovery(tab);
      this.post(tab, { type: "state", state: tab.state });
      return;
    }
    if (tab.refreshing) {
      this.abortQuietRefresh(tab);
    }
    this.clearNoticeActions(tab);
    if (tab.state.running && this.shouldCancelBeforeImmediateSend(tab)) {
      this.cancelActiveTurn(tab, false);
    } else {
      this.syncRecovery(tab);
      this.post(tab, { type: "state", state: tab.state });
    }
    await this.runPrompt(tab, entry.text, entry.attachments, entry.selection);
  }

  private async handleSend(
    tab: ChatTab,
    text: string,
    attachments: Attachment[],
    selection?: SelectionContext,
    clientId?: string,
  ): Promise<void> {
    this.clearNoticeActions(tab);
    const slash = parseSlashCommand(text);
    if ((slash === "/login" || slash === "/auth") && this.auth) {
      tab.state.error = undefined;
      this.auth.openLoginPrompt();
      this.post(tab, { type: "state", state: tab.state });
      this.post(tab, { type: "authState", auth: this.auth.getState() });
      return;
    }
    const sessionNotReady =
      tab.replayMode ||
      tab.state.loading ||
      tab.state.sessionId.startsWith("pending-");
    if (!sessionNotReady && tab.refreshing) {
      this.abortQuietRefresh(tab);
    }
    if (
      tab.state.running &&
      !sessionNotReady &&
      readQueueBehavior() === "interrupt"
    ) {
      if (this.shouldCancelBeforeImmediateSend(tab)) {
        this.cancelActiveTurn(tab, false);
      }
      await this.runPrompt(tab, text, attachments, selection);
      return;
    }
    if (sessionNotReady || tab.state.running) {
      tab.state.queued.push({
        id: clientId || randomUUID(),
        text,
        attachments,
        selection,
      });
      const retryInit =
        tab.state.sessionId.startsWith("pending-") && tab.initFailed;
      if (retryInit) {
        tab.initFailed = false;
        tab.state.error = undefined;
      }
      this.syncRecovery(tab);
      this.post(tab, { type: "state", state: tab.state });
      if (retryInit) {
        void this.initNewTab(tab, tab.state.sessionId);
      }
      return;
    }
    await this.runPrompt(tab, text, attachments, selection);
  }

  private async drainQueue(tab: ChatTab): Promise<void> {
    if (
      tab.disposed ||
      tab.state.running ||
      tab.replayMode ||
      tab.state.loading ||
      tab.refreshing ||
      tab.state.sessionId.startsWith("pending-") ||
      tab.state.queued.length === 0
    ) {
      return;
    }
    const next = tab.state.queued.shift();
    if (!next) {
      return;
    }
    this.syncRecovery(tab);
    await this.runPrompt(tab, next.text, next.attachments, next.selection);
  }

  private async withDispatchLock<T>(
    tab: ChatTab,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = tab.dispatchLock;
    let release!: () => void;
    tab.dispatchLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async waitForPromise(
    promise: Promise<void>,
    timeoutMs: number,
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        promise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  private async waitForPendingCancel(tab: ChatTab): Promise<void> {
    const pending = tab.cancellingPrompt;
    if (!pending) {
      return;
    }
    await this.waitForPromise(pending, CANCEL_DRAIN_TIMEOUT_MS);
  }

  private launchTrackedPrompt(
    tab: ChatTab,
    blocks: ContentBlock[],
  ): Promise<{ stopReason?: string; usage?: TurnUsage }> {
    const raw = this.acp.prompt(tab.state.sessionId, blocks);
    const tracked = raw.then(
      () => undefined,
      () => undefined,
    );
    tab.activePrompt = tracked;
    void tracked.finally(() => {
      if (tab.activePrompt === tracked) {
        tab.activePrompt = undefined;
      }
    });
    return raw;
  }

  private async awaitPromptWithRetry(
    tab: ChatTab,
    token: number,
    blocks: ContentBlock[],
    initialRaw: Promise<{ stopReason?: string; usage?: TurnUsage }>,
    prevPrompt?: Promise<void>,
  ): Promise<{ stopReason?: string; usage?: TurnUsage }> {
    let currentRaw = initialRaw;
    let retriedWaitingInput = false;
    let cancelRetries = 0;

    for (;;) {
      try {
        return await currentRaw;
      } catch (err) {
        if (tab.disposed || tab.turnToken !== token) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (PROMPT_WAITING_INPUT_RE.test(msg) && !retriedWaitingInput) {
          retriedWaitingInput = true;
          this.clearPendingPermissions(tab);
          this.clearPendingElicitations(tab);
          this.syncTabIcon(tab);
          if (
            !tab.cancellingPrompt &&
            !tab.state.sessionId.startsWith("pending-")
          ) {
            if (prevPrompt) {
              tab.cancellingPrompt = prevPrompt;
              void prevPrompt.finally(() => {
                if (tab.cancellingPrompt === prevPrompt) {
                  tab.cancellingPrompt = undefined;
                }
              });
            }
            this.acp.cancel(tab.state.sessionId);
          }
          if (tab.cancellingPrompt) {
            await this.waitForPendingCancel(tab);
          } else if (prevPrompt) {
            await this.waitForPromise(prevPrompt, CANCEL_DRAIN_TIMEOUT_MS);
          } else {
            await sleep(150);
          }
          if (tab.disposed || tab.turnToken !== token) {
            throw err;
          }
          currentRaw = this.launchTrackedPrompt(tab, blocks);
          continue;
        }
        if (PROMPT_CANCELLING_RE.test(msg) && cancelRetries < 3) {
          cancelRetries += 1;
          if (tab.cancellingPrompt) {
            await this.waitForPendingCancel(tab);
          } else if (cancelRetries === 1 && prevPrompt) {
            await this.waitForPromise(prevPrompt, 500);
          } else {
            await sleep(150 * cancelRetries);
          }
          if (tab.disposed || tab.turnToken !== token) {
            throw err;
          }
          currentRaw = this.launchTrackedPrompt(tab, blocks);
          continue;
        }
        throw err;
      }
    }
  }

  private shouldMaskSensitive(): boolean {
    return vscode.workspace
      .getConfiguration("agyCode")
      .get<boolean>("maskSensitiveData", false);
  }

  private async buildPromptBlocks(
    text: string,
    attachments: Attachment[],
    selection: SelectionContext | undefined,
    maskSensitive: boolean,
  ): Promise<{ blocks: ContentBlock[]; maskedCategories: string[] }> {
    const blocks: ContentBlock[] = [];
    const extraNotes: string[] = [];
    const categories = new Set<string>();

    const applyMask = (raw: string): string => {
      if (!maskSensitive) {
        return raw;
      }
      const res = maskSensitiveText(raw);
      for (const category of res.categories) {
        categories.add(category);
      }
      return res.text;
    };

    if (selection) {
      const selText = applyMask(selection.text);
      blocks.push({
        type: "resource",
        resource: {
          uri: vscode.Uri.file(selection.filePath).toString(),
          mimeType: "text/plain",
          text: `Lines ${selection.startLine}-${selection.endLine} of ${selection.filePath}:\n${selText}`,
        },
      });
    }

    for (const att of attachments) {
      if (att.kind === "image") {
        let base64 = att.content ? stripDataUrlPrefix(att.content) : undefined;
        if (!base64 && att.path) {
          try {
            const buf = await readFile(att.path);
            base64 = buf.toString("base64");
          } catch {
            extraNotes.push(`[Image unreadable: ${att.path}]`);
          }
        }
        if (base64) {
          blocks.push({
            type: "image",
            data: base64,
            mimeType: att.mimeType || "image/png",
          });
        }
        continue;
      }

      let fileText = att.content;
      if (fileText === undefined && att.path) {
        try {
          const info = await stat(att.path);
          if (info.size <= MAX_TEXT_FILE_BYTES) {
            const buf = await readFile(att.path);
            if (!isBinaryBuffer(buf)) {
              fileText = buf.toString("utf8");
            }
          }
        } catch {
          extraNotes.push(`[File unreadable: ${att.path}]`);
        }
      }

      if (fileText !== undefined) {
        const uri = att.path
          ? vscode.Uri.file(att.path).toString()
          : `file:///${encodeURIComponent(att.name)}`;
        blocks.push({
          type: "resource",
          resource: {
            uri,
            mimeType: att.mimeType || "text/plain",
            text: applyMask(fileText),
          },
        });
      } else {
        extraNotes.push(`[Attached binary file: ${att.path ?? att.name}]`);
      }
    }

    const maskedText = applyMask(text);
    const combinedText = [maskedText, ...extraNotes].filter(Boolean).join("\n\n");
    if (combinedText || blocks.length === 0) {
      blocks.push({ type: "text", text: combinedText });
    }

    return {
      blocks,
      maskedCategories: Array.from(categories).sort(),
    };
  }

  private async reattachSessionIfNeeded(tab: ChatTab): Promise<void> {
    if (
      tab.disposed ||
      !tab.needsReload ||
      tab.state.sessionId.startsWith("pending-")
    ) {
      return;
    }
    const buffer: ChatMessage[] = [];
    const prevBuffer = tab.refreshBuffer;
    const prevRefreshAssistant = tab.refreshAssistantId;
    tab.refreshBuffer = buffer;
    tab.refreshAssistantId = undefined;
    try {
      const loaded = await this.acp.loadSession(
        tab.state.sessionId,
        tab.state.cwd,
      );
      if (tab.disposed) {
        return;
      }
      tab.needsReload = false;
      if (loaded) {
        await this.restoreSessionSettings(tab, loaded);
      }
    } finally {
      if (tab.refreshBuffer === buffer) {
        tab.refreshBuffer = prevBuffer;
        tab.refreshAssistantId = prevRefreshAssistant;
      }
    }
  }

  /**
   * Re-apply the tab's active mode (e.g. `auto` or `bypass` -> underlying `auto`)
   * and non-mode config options (e.g. model / thought level) after `session/close`
   * + `session/load` or ACP reconnect, because closing/reloading resets in-memory
   * session mode on the ACP server back to its default.
   */
  private async restoreSessionSettings(
    tab: ChatTab,
    loaded: SessionConfigState,
  ): Promise<void> {
    const prevModeId = tab.state.currentModeId;
    const prevConfigOptions = tab.state.configOptions;
    const loadedModes = Array.isArray(loaded.modes) ? loaded.modes : [];
    const loadedConfigOptions = Array.isArray(loaded.configOptions)
      ? loaded.configOptions
      : [];

    if (loadedModes.length > 0) {
      tab.state.modes = withBypassMode(loadedModes);
    }
    if (loadedConfigOptions.length > 0) {
      tab.state.configOptions = withBypassConfigOptions(
        loadedConfigOptions,
        prevModeId === BYPASS_MODE_ID,
      );
    }

    const desiredServerMode =
      prevModeId === BYPASS_MODE_ID
        ? loadedModes.some((mode) => mode.id === "auto") ||
          this.hasAutoMode(tab)
          ? "auto"
          : undefined
        : prevModeId || undefined;

    if (desiredServerMode) {
      const modeSupported =
        loadedModes.length === 0 ||
        loadedModes.some((mode) => mode.id === desiredServerMode);
      if (
        modeSupported &&
        loaded.currentModeId !== desiredServerMode &&
        typeof this.acp.setMode === "function"
      ) {
        try {
          await this.acp.setMode(tab.state.sessionId, desiredServerMode);
          if (tab.disposed) {
            return;
          }
          tab.state.currentModeId = prevModeId;
          if (tab.state.configOptions.length > 0) {
            tab.state.configOptions = setModeConfigValue(
              tab.state.configOptions,
              prevModeId,
            );
          }
        } catch {
          if (tab.disposed) {
            return;
          }
          if (loaded.currentModeId && prevModeId !== BYPASS_MODE_ID) {
            tab.state.currentModeId = loaded.currentModeId;
          }
        }
      } else {
        tab.state.currentModeId =
          prevModeId === BYPASS_MODE_ID || modeSupported
            ? prevModeId
            : loaded.currentModeId || prevModeId;
        if (tab.state.configOptions.length > 0 && tab.state.currentModeId) {
          tab.state.configOptions = setModeConfigValue(
            tab.state.configOptions,
            tab.state.currentModeId,
          );
        }
      }
    } else if (loaded.currentModeId) {
      tab.state.currentModeId = loaded.currentModeId;
    }

    if (
      loadedConfigOptions.length > 0 &&
      prevConfigOptions.length > 0 &&
      typeof this.acp.setConfigOption === "function"
    ) {
      for (const prevOpt of prevConfigOptions) {
        if (tab.disposed) {
          return;
        }
        if (isModeConfigOption(prevOpt) || !prevOpt.currentValue) {
          continue;
        }
        const loadedOpt = loadedConfigOptions.find(
          (opt) => opt.id === prevOpt.id,
        );
        if (
          !loadedOpt ||
          loadedOpt.currentValue === prevOpt.currentValue ||
          !loadedOpt.options.some(
            (choice) => choice.value === prevOpt.currentValue,
          )
        ) {
          continue;
        }
        try {
          const updated = await this.acp.setConfigOption(
            tab.state.sessionId,
            prevOpt.id,
            prevOpt.currentValue,
          );
          if (tab.disposed) {
            return;
          }
          if (Array.isArray(updated) && updated.length > 0) {
            tab.state.configOptions = withBypassConfigOptions(
              updated,
              tab.state.currentModeId === BYPASS_MODE_ID,
            );
            if (tab.state.currentModeId) {
              tab.state.configOptions = setModeConfigValue(
                tab.state.configOptions,
                tab.state.currentModeId,
              );
            }
          }
        } catch {
          this.output?.appendLine(
            `[warn] Failed to restore config option ${prevOpt.id} after session reload`,
          );
        }
      }
    }
  }

  /**
   * Record the server's own `updatedAt` after a local turn completes so the next
   * remote poll does not mistake our own local turn for an external edit and
   * trigger an unnecessary `session/close` + `session/load`.
   */
  private async syncLocalTurnBaseline(
    tab: ChatTab,
    token: number,
  ): Promise<void> {
    if (
      this.shuttingDown ||
      !this.remoteControlActive ||
      tab.disposed ||
      tab.turnToken !== token ||
      tab.state.running ||
      tab.state.sessionId.startsWith("pending-")
    ) {
      return;
    }
    try {
      const sessions = await this.acp.listSessions(tab.state.cwd);
      if (
        this.shuttingDown ||
        tab.disposed ||
        tab.turnToken !== token ||
        tab.state.running ||
        tab.remoteTurnActive
      ) {
        return;
      }
      const remote = sessions.find(
        (session) => session.sessionId === tab.state.sessionId,
      );
      if (
        remote?.updatedAt &&
        (!tab.lastSyncedUpdatedAt ||
          shouldSyncSession(remote.updatedAt, tab.lastSyncedUpdatedAt))
      ) {
        tab.lastSyncedUpdatedAt = remote.updatedAt;
      }
    } catch {
      return;
    }
  }

  private handleAcpStatus(
    status: ServerStatus | string,
    message?: string,
  ): void {
    if (this.shuttingDown) {
      return;
    }
    if (status === "error" || status === "disconnected") {
      const errMsg =
        message?.trim() || "ACP server disconnected. Send a message to reconnect.";
      for (const tab of this.tabs.values()) {
        if (tab.disposed) {
          continue;
        }
        if (
          !tab.state.sessionId.startsWith("pending-") &&
          !tab.state.loading &&
          !tab.replayMode
        ) {
          tab.needsReload = true;
        }
        if (tab.refreshing) {
          this.abortQuietRefresh(tab);
        }
        const hadActiveWork =
          tab.state.running ||
          tab.remoteTurnActive ||
          tab.pendingPermissions.size > 0 ||
          tab.pendingElicitations.size > 0;
        if (!hadActiveWork) {
          continue;
        }
        tab.turnToken += 1;
        tab.cancelEpoch += 1;
        tab.activePrompt = undefined;
        tab.cancellingPrompt = undefined;
        this.clearRemoteTurn(tab);
        this.clearPendingPermissions(tab);
        this.clearPendingElicitations(tab);
        const activeId = tab.activeAssistantId;
        this.finishStreaming(tab, "failed");
        tab.activeAssistantId = undefined;
        if (activeId) {
          const idx = tab.state.messages.findIndex((m) => m.id === activeId);
          if (idx >= 0 && isEmptyAssistant(tab.state.messages[idx])) {
            tab.state.messages.splice(idx, 1);
          }
        }
        tab.state.running = false;
        tab.state.error = errMsg;
        this.sidebar.setRunning(tab.state.sessionId, false);
        this.syncRecovery(tab);
        if (!tab.panel.active) {
          tab.unread = true;
        }
        this.syncTabIcon(tab);
        this.post(tab, { type: "state", state: tab.state });
        this.post(tab, { type: "error", message: errMsg });
        this.post(tab, { type: "turnDone", messageId: activeId });
      }
      return;
    }

    if (status === "idle") {
      for (const tab of this.tabs.values()) {
        if (
          !tab.disposed &&
          !tab.state.sessionId.startsWith("pending-") &&
          !tab.state.loading &&
          !tab.replayMode
        ) {
          tab.needsReload = true;
        }
      }
      return;
    }

    if (status === "ready") {
      for (const tab of this.tabs.values()) {
        if (
          !tab.disposed &&
          tab.needsReload &&
          !tab.state.running &&
          !tab.remoteTurnActive &&
          !tab.state.loading &&
          !tab.replayMode &&
          !tab.refreshing &&
          !tab.state.sessionId.startsWith("pending-")
        ) {
          void this.withDispatchLock(tab, () =>
            this.reattachSessionIfNeeded(tab),
          ).catch(() => undefined);
        }
      }
    }
  }

  private async runPrompt(
    tab: ChatTab,
    text: string,
    attachments: Attachment[],
    selection?: SelectionContext,
  ): Promise<void> {
    const startCancelEpoch = tab.cancelEpoch;
    const maskSensitive = this.shouldMaskSensitive();
    const slashCommand = parseSlashCommand(text);
    const usageBefore = tab.state.usage?.used;

    tab.state.running = true;
    tab.pendingDispatches += 1;

    let launched:
      | {
          token: number;
          blocks: ContentBlock[];
          prevPrompt?: Promise<void>;
          rawPrompt: Promise<{ stopReason?: string; usage?: TurnUsage }>;
          assistantMessage: ChatMessage;
        }
      | undefined;

    try {
      launched = await this.withDispatchLock(tab, async () => {
        if (tab.disposed || tab.cancelEpoch !== startCancelEpoch) {
          return undefined;
        }
        if (tab.cancellingPrompt) {
          await this.waitForPendingCancel(tab);
          if (tab.disposed || tab.cancelEpoch !== startCancelEpoch) {
            return undefined;
          }
        }
        if (tab.needsReload) {
          await this.reattachSessionIfNeeded(tab);
          if (tab.disposed || tab.cancelEpoch !== startCancelEpoch) {
            return undefined;
          }
        }
        const { blocks, maskedCategories } = await this.buildPromptBlocks(
          text,
          attachments,
          selection,
          maskSensitive,
        );
        if (tab.disposed || tab.cancelEpoch !== startCancelEpoch) {
          return undefined;
        }

        const token = ++tab.turnToken;
        tab.cancelledTurnToken = undefined;
        this.clearRemoteTurn(tab);
        tab.refreshBuffer = undefined;
        tab.refreshAssistantId = undefined;
        let removedEmptyPrev = false;
        if (tab.activeAssistantId) {
          const prevIndex = tab.state.messages.findIndex(
            (m) => m.id === tab.activeAssistantId,
          );
          if (prevIndex >= 0 && isEmptyAssistant(tab.state.messages[prevIndex])) {
            tab.state.messages.splice(prevIndex, 1);
            removedEmptyPrev = true;
          }
        }
        this.finishStreaming(tab, "completed");

        const initialMask = maskSensitive
          ? maskSensitiveText(text)
          : { text, categories: [], count: 0 };
        const displayText = initialMask.text;
        const displaySelection =
          selection && maskSensitive
            ? { ...selection, text: maskSensitiveText(selection.text).text }
            : selection;
        const displayAttachments =
          attachments.length > 0
            ? attachments.map((att) =>
                att.kind === "file" && att.content && maskSensitive
                  ? { ...att, content: maskSensitiveText(att.content).text }
                  : att,
              )
            : undefined;
        const now = Date.now();
        const userMessage: ChatMessage = {
          id: randomUUID(),
          role: "user",
          text: displayText,
          attachments: displayAttachments,
          selection: displaySelection,
          masked:
            maskedCategories.length > 0 ? maskedCategories : undefined,
          timestamp: now,
        };
        const assistantMessage: ChatMessage = {
          id: randomUUID(),
          role: "assistant",
          text: "",
          timestamp: now,
          streaming: true,
        };

        tab.state.messages.push(userMessage, assistantMessage);
        this.noteMessagesAppended(tab, removedEmptyPrev ? 1 : 2);
        tab.activeAssistantId = assistantMessage.id;
        tab.state.running = true;
        tab.unread = false;
        tab.state.error = undefined;
        this.syncTabIcon(tab);
        this.syncRecovery(tab);

        let titleUpdated = false;
        if (
          (tab.state.title === "New Session" || tab.state.title === "Untitled") &&
          !this.sidebar.getCustomTitle(tab.state.sessionId)
        ) {
          const nextTitle = deriveTitle(
            displayText || attachments[0]?.name || "Session",
          );
          tab.state.title = nextTitle;
          tab.panel.title = nextTitle;
          titleUpdated = true;
        }

        if (!tab.persisted) {
          tab.persisted = true;
          this.sidebar.upsertSession({
            sessionId: tab.state.sessionId,
            cwd: tab.state.cwd,
            title: tab.state.title,
            updatedAt: new Date().toISOString(),
          });
          if (tab.panel.active) {
            this.sidebar.setActiveSession(tab.state.sessionId);
          }
          this.syncOpenTabs();
        } else if (titleUpdated) {
          this.sidebar.updateSessionTitle(tab.state.sessionId, tab.state.title);
          this.syncOpenTabs();
        }

        this.sidebar.setRunning(tab.state.sessionId, true);
        this.post(tab, { type: "state", state: tab.state });

        const prevPrompt = tab.activePrompt;
        const rawPrompt = this.launchTrackedPrompt(tab, blocks);
        return { token, blocks, prevPrompt, rawPrompt, assistantMessage };
      });
    } catch (err) {
      tab.pendingDispatches = Math.max(0, tab.pendingDispatches - 1);
      if (tab.disposed || tab.cancelEpoch !== startCancelEpoch) {
        return;
      }
      if (tab.pendingDispatches === 0 && !tab.activePrompt) {
        tab.state.running = false;
        this.sidebar.setRunning(tab.state.sessionId, false);
        this.syncRecovery(tab);
      }
      const message = err instanceof Error ? err.message : String(err);
      if (this.auth && isAuthRequiredError(err)) {
        tab.state.error = undefined;
        this.post(tab, { type: "state", state: tab.state });
        this.auth.markRequired(message);
        this.post(tab, { type: "authState", auth: this.auth.getState() });
        this.syncTabIcon(tab);
        return;
      }
      tab.state.error = message;
      this.post(tab, { type: "state", state: tab.state });
      this.post(tab, { type: "error", message });
      if (!tab.panel.active) {
        tab.unread = true;
      }
      this.syncTabIcon(tab);
      this.maybeNotify(
        "Agy Code — Error",
        message.trim() || tab.state.title?.trim() || "Agent encountered an error",
        tab.state.sessionId,
      );
      return;
    }

    tab.pendingDispatches = Math.max(0, tab.pendingDispatches - 1);
    if (!launched || tab.disposed || tab.turnToken !== launched.token) {
      return;
    }

    const { token, assistantMessage } = launched;

    try {
      const res = await this.awaitPromptWithRetry(
        tab,
        token,
        launched.blocks,
        launched.rawPrompt,
        launched.prevPrompt,
      );
      if (tab.disposed || tab.turnToken !== token) {
        return;
      }
      const finalAssistant =
        (tab.activeAssistantId
          ? tab.state.messages.find((m) => m.id === tab.activeAssistantId)
          : undefined) ?? assistantMessage;
      const doneAt = Date.now();
      assistantMessage.streaming = false;
      finalAssistant.streaming = false;
      finishActiveThought(assistantMessage, doneAt);
      finishActiveThought(finalAssistant, doneAt);
      if (res.usage) {
        finalAssistant.turnUsage = res.usage;
      }
      this.finishStreaming(tab, "completed", doneAt);
      tab.state.running = false;
      tab.activeAssistantId = undefined;
      this.clearPendingPermissions(tab);
      this.clearPendingElicitations(tab);
      this.sidebar.setRunning(tab.state.sessionId, false);
      this.sidebar.touchSession(tab.state.sessionId);
      this.syncRecovery(tab);
      if (isEmptyAssistant(finalAssistant)) {
        const idx = tab.state.messages.indexOf(finalAssistant);
        if (slashCommand && idx >= 0) {
          const notice = formatSlashNotice(slashCommand, {
            stopReason: res.stopReason,
            usageBefore,
            usageAfter: tab.state.usage?.used,
          });
          finalAssistant.role = "notice";
          finalAssistant.text = notice.text;
          finalAssistant.tone = notice.tone;
        } else if (idx >= 0) {
          tab.state.messages.splice(idx, 1);
        }
      }
      this.post(tab, { type: "state", state: tab.state });
      this.post(tab, {
        type: "turnDone",
        messageId: finalAssistant.id,
        stopReason: res.stopReason,
        ...(res.usage ? { usage: res.usage } : {}),
      });
      if (res.stopReason !== "cancelled" && tab.state.queued.length === 0) {
        if (!tab.panel.active) {
          tab.unread = true;
        }
        this.maybeNotify(
          "Agy Code — Done",
          tab.state.title?.trim() || "Agent finished working",
          tab.state.sessionId,
        );
      }
      void this.drainQueue(tab);
      this.syncTabIcon(tab);
      void this.syncLocalTurnBaseline(tab, token);
    } catch (err) {
      if (tab.disposed || tab.turnToken !== token) {
        return;
      }
      const finalAssistant =
        (tab.activeAssistantId
          ? tab.state.messages.find((m) => m.id === tab.activeAssistantId)
          : undefined) ?? assistantMessage;
      const failedAt = Date.now();
      assistantMessage.streaming = false;
      finalAssistant.streaming = false;
      const finalized = this.finishStreaming(tab, "failed", failedAt);
      finishActiveThought(assistantMessage, failedAt);
      finishActiveThought(finalAssistant, failedAt);
      tab.state.running = false;
      tab.activeAssistantId = undefined;
      this.clearPendingPermissions(tab);
      this.clearPendingElicitations(tab);
      this.sidebar.setRunning(tab.state.sessionId, false);
      this.syncRecovery(tab);
      const message = err instanceof Error ? err.message : String(err);
      const finalIdx = tab.state.messages.indexOf(finalAssistant);
      if (this.auth && isAuthRequiredError(err)) {
        if (finalIdx >= 0 && isEmptyAssistant(finalAssistant)) {
          tab.state.messages.splice(finalIdx, 1);
        }
        tab.state.error = undefined;
        this.post(tab, { type: "state", state: tab.state });
        this.post(tab, { type: "turnDone", messageId: finalAssistant.id });
        this.auth.markRequired(message);
        this.post(tab, { type: "authState", auth: this.auth.getState() });
        this.syncTabIcon(tab);
        return;
      }
      if (slashCommand && finalIdx >= 0 && isEmptyAssistant(finalAssistant)) {
        const notice = formatSlashNotice(slashCommand, { error: message });
        finalAssistant.role = "notice";
        finalAssistant.text = notice.text;
        finalAssistant.tone = notice.tone;
        tab.state.error = undefined;
        this.post(tab, { type: "state", state: tab.state });
      } else {
        if (finalIdx >= 0 && isEmptyAssistant(finalAssistant)) {
          tab.state.messages.splice(finalIdx, 1);
          tab.state.error = message;
          this.post(tab, { type: "state", state: tab.state });
        } else {
          tab.state.error = message;
          if (finalized) {
            this.post(tab, { type: "state", state: tab.state });
          }
        }
        this.post(tab, { type: "error", message });
      }
      this.post(tab, { type: "turnDone", messageId: finalAssistant.id });
      if (!tab.panel.active) {
        tab.unread = true;
      }
      this.syncTabIcon(tab);
      this.maybeNotify(
        "Agy Code — Error",
        message.trim() || tab.state.title?.trim() || "Agent encountered an error",
        tab.state.sessionId,
      );
    }
  }

  private computeTabIconState(tab: ChatTab): SessionTabStatus {
    if (
      tab.unread ||
      tab.pendingPermissions.size > 0 ||
      tab.pendingElicitations.size > 0
    ) {
      return "unread";
    }
    if (tab.state.running || tab.remoteTurnActive) {
      return "running";
    }
    return "idle";
  }

  private syncTabIcon(tab: ChatTab): void {
    if (tab.disposed) {
      return;
    }
    const next = this.computeTabIconState(tab);
    if (tab.iconState !== next) {
      tab.iconState = next;
      const suffix = next === "idle" ? "" : `-${next}`;
      tab.panel.iconPath = {
        light: vscode.Uri.joinPath(
          this.extensionUri,
          "media",
          `agy-tab-light${suffix}.svg`,
        ),
        dark: vscode.Uri.joinPath(
          this.extensionUri,
          "media",
          `agy-tab-dark${suffix}.svg`,
        ),
      };
    }
    const sessionId = tab.state.sessionId;
    if (
      sessionId &&
      !sessionId.startsWith("pending-") &&
      (tab.reportedSidebarSessionId !== sessionId ||
        tab.reportedSidebarStatus !== next)
    ) {
      tab.reportedSidebarSessionId = sessionId;
      tab.reportedSidebarStatus = next;
      this.sidebar.setTabStatus?.(sessionId, next);
    }
  }

  private maybeNotify(title: string, body: string, sessionId?: string): void {
    if (vscode.window.state?.focused !== false) {
      return;
    }
    const enabled = vscode.workspace
      .getConfiguration("agyCode")
      .get<boolean>("notifications", true);
    if (!enabled) {
      return;
    }
    const normalizedSession =
      sessionId && !sessionId.startsWith("pending-") ? sessionId : undefined;
    const launchUri = buildNotificationUri(
      vscode.env?.uriScheme || "vscode",
      EXTENSION_ID,
      normalizedSession,
    );
    const editorMeta = readEditorNotificationMeta(vscode.env?.appRoot);
    sendNativeNotification(title, body, {
      launchUri,
      appUserModelId: editorMeta.win32AppUserModelId,
      darwinBundleId: editorMeta.darwinBundleId,
    });
  }

  private clearPendingPermissions(tab: ChatTab): void {
    for (const [requestId, entry] of tab.pendingPermissions) {
      entry.resolve({ outcome: "cancelled" });
      this.post(tab, { type: "permissionResolved", requestId });
    }
    tab.pendingPermissions.clear();
    tab.state.pendingPermission = undefined;
  }

  private cancelActiveTurn(tab: ChatTab, appendNotice: boolean): void {
    tab.turnToken += 1;
    tab.cancelEpoch += 1;
    tab.cancelledTurnToken = tab.turnToken;
    this.clearRemoteTurn(tab);
    this.clearPendingPermissions(tab);
    this.clearPendingElicitations(tab);
    if (tab.activePrompt) {
      const cancelling = tab.activePrompt;
      tab.activePrompt = undefined;
      tab.cancellingPrompt = cancelling;
      void cancelling.finally(() => {
        if (tab.cancellingPrompt === cancelling) {
          tab.cancellingPrompt = undefined;
        }
      });
    }
    if (!tab.state.sessionId.startsWith("pending-")) {
      this.acp.cancel(tab.state.sessionId);
    }
    const activeId = tab.activeAssistantId;
    this.finishStreaming(tab, "failed");
    tab.activeAssistantId = undefined;
    tab.state.running = false;
    tab.unread = false;
    this.syncTabIcon(tab);
    this.sidebar.setRunning(tab.state.sessionId, false);
    if (activeId) {
      const idx = tab.state.messages.findIndex((m) => m.id === activeId);
      if (idx >= 0 && isEmptyAssistant(tab.state.messages[idx])) {
        tab.state.messages.splice(idx, 1);
      }
    }
    if (appendNotice) {
      tab.state.messages.push({
        id: randomUUID(),
        role: "notice",
        tone: "success",
        text: "Generation stopped",
        timestamp: Date.now(),
      });
      this.noteMessagesAppended(tab, 1);
    }
    this.syncRecovery(tab);
    this.post(tab, {
      type: "turnDone",
      messageId: activeId,
      stopReason: "cancelled",
    });
    this.post(tab, { type: "state", state: tab.state });
  }

  private handleCancel(tab: ChatTab): void {
    if (
      !tab.state.running &&
      !tab.remoteTurnActive &&
      !tab.activePrompt &&
      tab.pendingPermissions.size === 0 &&
      tab.pendingElicitations.size === 0
    ) {
      return;
    }
    this.cancelActiveTurn(tab, true);
  }

  private async handleSetConfig(
    tab: ChatTab,
    configId: string,
    value: string,
  ): Promise<void> {
    if (tab.state.sessionId.startsWith("pending-")) {
      return;
    }
    const isModeOption =
      configId === "mode" ||
      tab.state.configOptions.some(
        (opt) => opt.id === configId && isModeConfigOption(opt),
      );
    if (isModeOption && value === BYPASS_MODE_ID) {
      await this.enableBypassMode(tab, true);
      return;
    }
    try {
      const updated = await this.acp.setConfigOption(
        tab.state.sessionId,
        configId,
        value,
      );
      if (isModeOption) {
        tab.state.currentModeId = value;
      }
      const preserveBypass = tab.state.currentModeId === BYPASS_MODE_ID;
      if (updated.length > 0) {
        tab.state.configOptions = withBypassConfigOptions(
          updated,
          preserveBypass,
        );
      } else {
        tab.state.configOptions = tab.state.configOptions.map((opt) =>
          opt.id === configId ? { ...opt, currentValue: value } : opt,
        );
      }
      this.post(tab, {
        type: "configUpdated",
        configOptions: tab.state.configOptions,
        modes: isModeOption ? tab.state.modes : undefined,
        currentModeId: isModeOption ? value : undefined,
      });
    } catch (err) {
      this.post(tab, { type: "state", state: tab.state });
      this.post(tab, {
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async handleSetMode(tab: ChatTab, modeId: string): Promise<void> {
    if (tab.state.sessionId.startsWith("pending-")) {
      return;
    }
    if (modeId === BYPASS_MODE_ID) {
      await this.enableBypassMode(tab, true);
      return;
    }
    try {
      await this.acp.setMode(tab.state.sessionId, modeId);
      tab.state.currentModeId = modeId;
      tab.state.configOptions = setModeConfigValue(
        tab.state.configOptions,
        modeId,
      );
      this.post(tab, {
        type: "configUpdated",
        configOptions: tab.state.configOptions,
        modes: tab.state.modes,
        currentModeId: modeId,
      });
    } catch (err) {
      this.post(tab, { type: "state", state: tab.state });
      this.post(tab, {
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async handleResolvePermission(
    tab: ChatTab,
    requestId: string,
    optionId?: string,
    cancelled?: boolean,
    alwaysAllow?: boolean,
  ): Promise<void> {
    const entry = tab.pendingPermissions.get(requestId);
    if (!entry) {
      return;
    }
    const token = tab.turnToken;
    tab.pendingPermissions.delete(requestId);
    const wasShown = tab.state.pendingPermission?.requestId === requestId;
    if (wasShown) {
      tab.state.pendingPermission =
        tab.pendingPermissions.values().next().value?.prompt;
    }
    this.syncTabIcon(tab);
    if (alwaysAllow && entry.prompt.alwaysAllowRule && !cancelled) {
      const ruleText = formatPermissionRule(entry.prompt.alwaysAllowRule);
      try {
        await addPermissionRule(DEFAULT_SETTINGS_PATH, "allow", ruleText);
      } catch (err) {
        this.output?.appendLine(
          `[warn] Failed to save always-allow rule "${ruleText}": ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    const stale = tab.disposed || tab.turnToken !== token;
    const chosenId =
      cancelled || stale
        ? undefined
        : (optionId ??
            (alwaysAllow
              ? pickAllowOption(entry.prompt.options)?.optionId
              : undefined));
    const outcome: PermissionOutcome =
      cancelled || stale || !chosenId
        ? { outcome: "cancelled" }
        : { outcome: "selected", optionId: chosenId };
    entry.resolve(outcome);
    this.post(tab, { type: "permissionResolved", requestId });
    if (!stale && wasShown && tab.state.pendingPermission) {
      this.post(tab, {
        type: "permissionRequest",
        prompt: tab.state.pendingPermission,
      });
    }
    if (!tab.disposed && !tab.state.running && tab.remoteTurnActive) {
      this.markRemoteTurnActivity(tab);
    }
  }

  private clearPendingElicitations(tab: ChatTab): void {
    for (const [requestId, entry] of tab.pendingElicitations) {
      entry.resolve({ action: "cancel" });
      this.post(tab, { type: "elicitationResolved", requestId });
    }
    tab.pendingElicitations.clear();
    tab.state.pendingElicitation = undefined;
  }

  private handleResolveElicitation(
    tab: ChatTab,
    requestId: string,
    action: ElicitationAction,
    content?: Record<string, unknown>,
  ): void {
    const entry = tab.pendingElicitations.get(requestId);
    if (!entry) {
      return;
    }
    tab.pendingElicitations.delete(requestId);
    const wasShown = tab.state.pendingElicitation?.requestId === requestId;
    if (wasShown) {
      tab.state.pendingElicitation =
        tab.pendingElicitations.values().next().value?.prompt;
    }
    this.syncTabIcon(tab);
    if (action === "accept") {
      const answers = buildElicitationAnswers(entry.prompt, content);
      const answerText = formatElicitationAnswer(entry.prompt, content);
      if (answers.length > 0) {
        if (tab.activeAssistantId) {
          const activeIdx = tab.state.messages.findIndex(
            (m) => m.id === tab.activeAssistantId,
          );
          if (activeIdx >= 0) {
            const activeMsg = tab.state.messages[activeIdx];
            activeMsg.streaming = false;
            if (isEmptyAssistant(activeMsg)) {
              tab.state.messages.splice(activeIdx, 1);
            }
          }
          tab.activeAssistantId = undefined;
        }
        tab.state.messages.push({
          id: randomUUID(),
          role: "user",
          text: answerText,
          answers,
          timestamp: Date.now(),
        });
        this.noteMessagesAppended(tab, 1);
        this.post(tab, { type: "state", state: tab.state });
      }
      entry.resolve({ action: "accept", content: content ?? {} });
    } else {
      entry.resolve({ action });
    }
    this.post(tab, { type: "elicitationResolved", requestId });
    if (wasShown && tab.state.pendingElicitation) {
      this.post(tab, {
        type: "elicitationRequest",
        prompt: tab.state.pendingElicitation,
      });
    }
    if (!tab.disposed && !tab.state.running && tab.remoteTurnActive) {
      this.markRemoteTurnActivity(tab);
    }
  }

  private async handlePickFiles(tab: ChatTab, imagesOnly: boolean): Promise<void> {
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: true,
      canSelectFiles: true,
      canSelectFolders: false,
      filters: imagesOnly
        ? { Images: ["png", "jpg", "jpeg", "gif", "webp"] }
        : undefined,
    });
    if (!uris || uris.length === 0) {
      return;
    }
    await this.attachLocalUris(tab, uris, imagesOnly);
  }

  private async handleAttachUris(tab: ChatTab, rawUris: string[]): Promise<void> {
    const seen = new Set<string>();
    const uris: vscode.Uri[] = [];
    for (const raw of rawUris) {
      const parsed = parseDroppedUri(raw);
      if (!parsed || seen.has(parsed)) {
        continue;
      }
      seen.add(parsed);
      uris.push(vscode.Uri.file(parsed));
    }
    if (uris.length === 0) {
      return;
    }
    await this.attachLocalUris(tab, uris, false);
  }

  private async attachLocalUris(
    tab: ChatTab,
    uris: vscode.Uri[],
    imagesOnly = false,
  ): Promise<void> {
    const attachments: Attachment[] = [];
    let skippedDirs = 0;
    let firstDirPath = "";

    for (const uri of uris) {
      const filePath = uri.fsPath;
      const name = basename(filePath) || filePath;
      const ext = extname(filePath).toLowerCase();
      const imageMime = IMAGE_MIME[ext];

      try {
        const info = await stat(filePath);
        if (info.isDirectory()) {
          skippedDirs += 1;
          if (!firstDirPath) {
            firstDirPath = filePath;
          }
          continue;
        }
        if (imageMime || imagesOnly) {
          if (info.size > MAX_INLINE_IMAGE_BYTES) {
            this.post(tab, {
              type: "fileError",
              message: `Cannot attach "${name}" (image exceeds 10 MB limit)`,
              path: filePath,
              canOpenExternal: false,
              canReveal: false,
            });
            continue;
          }
          const buf = await readFile(filePath);
          attachments.push({
            id: randomUUID(),
            name,
            path: filePath,
            mimeType: imageMime ?? "image/png",
            kind: "image",
            content: buf.toString("base64"),
            size: info.size,
          });
          continue;
        }

        let content: string | undefined;
        let mimeType = "application/octet-stream";
        if (info.size <= MAX_TEXT_FILE_BYTES) {
          const buf = await readFile(filePath);
          if (!isBinaryBuffer(buf)) {
            content = buf.toString("utf8");
            mimeType = "text/plain";
          }
        }
        attachments.push({
          id: randomUUID(),
          name,
          path: filePath,
          mimeType,
          kind: "file",
          content,
          size: info.size,
        });
      } catch (err) {
        this.post(tab, {
          type: "fileError",
          ...formatOpenFileError(filePath, err, false),
          path: filePath,
        });
      }
    }

    if (attachments.length > 0) {
      this.post(tab, { type: "attachmentAdded", attachments });
    } else if (skippedDirs > 0) {
      this.post(tab, {
        type: "fileError",
        message: "Folders cannot be attached — drop individual files instead",
        path: firstDirPath,
        canOpenExternal: false,
        canReveal: false,
      });
    }
  }

  private async handleCopyImage(
    tab: ChatTab,
    dataUrl?: string,
    filePath?: string,
  ): Promise<void> {
    try {
      let buf: Buffer | null = null;
      if (dataUrl) {
        buf = decodePngDataUrl(dataUrl);
        if (!buf) {
          throw new Error("Invalid or oversized PNG image");
        }
      } else if (filePath) {
        const resolved = resolveLocalImagePath(filePath, tab.state.cwd);
        if (!resolved || extname(resolved).toLowerCase() !== ".png") {
          throw new Error("Only local PNG images can be copied");
        }
        const info = await stat(resolved);
        if (!info.isFile()) {
          throw new Error("Image path is not a file");
        }
        if (info.size > MAX_CLIPBOARD_PNG_BYTES) {
          throw new Error("Image exceeds 15 MB limit");
        }
        buf = await readFile(resolved);
      } else {
        throw new Error("No image provided");
      }
      await copyPngToClipboard(buf);
      this.post(tab, { type: "imageCopied", ok: true });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.post(tab, { type: "imageCopied", ok: false, error });
      this.post(tab, {
        type: "fileError",
        message: `Could not copy image: ${error}`,
        path: filePath ?? "",
        canOpenExternal: false,
        canReveal: false,
      });
    }
  }

  private async handleResolveImage(
    tab: ChatTab,
    src: string,
    version?: string,
    epoch?: number,
  ): Promise<void> {
    const epochField = epoch !== undefined ? { epoch } : {};
    const resolved = resolveLocalImagePath(src, tab.state.cwd);
    if (!resolved) {
      this.post(tab, {
        type: "imageResolved",
        src,
        error: "Unsupported image path",
        ...epochField,
      });
      return;
    }
    try {
      const info = await stat(resolved);
      if (!info.isFile()) {
        this.post(tab, {
          type: "imageResolved",
          src,
          error: "Not a file",
          ...epochField,
        });
        return;
      }
      if (info.size > MAX_INLINE_IMAGE_BYTES) {
        this.post(tab, {
          type: "imageResolved",
          src,
          error: "Image exceeds 10 MB limit",
          ...epochField,
        });
        return;
      }
      const ext = extname(resolved).toLowerCase();
      const mime = IMAGE_MIME[ext];
      if (!mime) {
        this.post(tab, {
          type: "imageResolved",
          src,
          error: "Unsupported image format",
          ...epochField,
        });
        return;
      }
      const nextVersion = `${info.mtimeMs}:${info.size}`;
      if (version && version === nextVersion) {
        this.post(tab, {
          type: "imageResolved",
          src,
          version: nextVersion,
          unchanged: true,
          ...epochField,
        });
        return;
      }
      const buf = await readFile(resolved);
      this.post(tab, {
        type: "imageResolved",
        src,
        dataUrl: `data:${mime};base64,${buf.toString("base64")}`,
        version: nextVersion,
        ...epochField,
      });
    } catch (err) {
      this.post(tab, {
        type: "imageResolved",
        src,
        error: err instanceof Error ? err.message : String(err),
        ...epochField,
      });
    }
  }

  private resolveLocalPath(
    tab: ChatTab,
    filePath: string,
  ): { path: string; line?: number } {
    const target = resolveLocalFileTarget(filePath, tab.state.cwd);
    return { path: target?.path ?? filePath, line: target?.line };
  }

  private async handleOpenFile(
    tab: ChatTab,
    filePath: string,
    line?: number,
  ): Promise<void> {
    const target = this.resolveLocalPath(tab, filePath);
    const resolved = target.path;
    const targetLine = line ?? target.line;
    const uri = vscode.Uri.file(resolved);

    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(uri.fsPath);
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? (err as { code?: unknown }).code
          : undefined;
      const exists = code !== undefined && code !== "ENOENT" && code !== "ENOTDIR";
      this.post(tab, {
        type: "fileError",
        ...formatOpenFileError(uri.fsPath, err, exists),
        path: uri.fsPath,
      });
      return;
    }

    try {
      if (info.isDirectory()) {
        await vscode.commands.executeCommand("revealFileInOS", uri);
        return;
      }
      if (OPEN_IMAGE_EXTS.has(extname(uri.fsPath).toLowerCase())) {
        await vscode.commands.executeCommand("vscode.open", uri);
        return;
      }
      const doc = await vscode.workspace.openTextDocument(uri);
      const lineIndex = targetLine && targetLine > 0 ? targetLine - 1 : 0;
      const selection = targetLine
        ? new vscode.Range(lineIndex, 0, lineIndex, 0)
        : undefined;
      await vscode.window.showTextDocument(doc, {
        preview: false,
        selection,
      });
    } catch (err) {
      this.post(tab, {
        type: "fileError",
        ...formatOpenFileError(uri.fsPath, err, true),
        path: uri.fsPath,
      });
    }
  }

  private async handleOpenArtifact(
    tab: ChatTab,
    filePath: string,
    mode: "preview" | "source",
  ): Promise<void> {
    const brainDir = resolveBrainDir(tab.state.sessionId);
    if (!brainDir || !filePath) {
      this.post(tab, {
        type: "fileError",
        message: "Artifact is not available for this session",
        path: filePath,
        canOpenExternal: false,
        canReveal: false,
      });
      return;
    }

    const isOutside = (base: string, candidate: string): boolean => {
      const rel = relative(base, candidate);
      return (
        !rel ||
        rel === ".." ||
        rel.startsWith(`..${sep}`) ||
        isAbsolute(rel)
      );
    };

    const root = resolve(brainDir);
    const resolved = resolve(filePath);
    if (isOutside(root, resolved) || extname(resolved).toLowerCase() !== ".md") {
      this.post(tab, {
        type: "fileError",
        message: "Artifact path is outside the current session",
        path: filePath,
        canOpenExternal: false,
        canReveal: false,
      });
      return;
    }

    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(resolved);
    } catch (err) {
      this.post(tab, {
        type: "fileError",
        ...formatOpenFileError(resolved, err, false),
        path: resolved,
      });
      return;
    }

    if (info.isSymbolicLink()) {
      this.post(tab, {
        type: "fileError",
        message: "Artifact path is outside the current session",
        path: filePath,
        canOpenExternal: false,
        canReveal: false,
      });
      return;
    }

    if (!info.isFile()) {
      this.post(tab, {
        type: "fileError",
        message: `Artifact is not a file: "${basename(resolved) || resolved}"`,
        path: resolved,
        canOpenExternal: false,
        canReveal: false,
      });
      return;
    }

    let realRoot: string;
    let realTarget: string;
    try {
      [realRoot, realTarget] = await Promise.all([
        realpath(root),
        realpath(resolved),
      ]);
    } catch (err) {
      this.post(tab, {
        type: "fileError",
        ...formatOpenFileError(resolved, err, false),
        path: resolved,
      });
      return;
    }

    if (isOutside(realRoot, realTarget)) {
      this.post(tab, {
        type: "fileError",
        message: "Artifact path is outside the current session",
        path: filePath,
        canOpenExternal: false,
        canReveal: false,
      });
      return;
    }

    const uri = vscode.Uri.file(resolved);
    if (mode === "preview") {
      try {
        await vscode.commands.executeCommand("markdown.showPreview", uri);
        return;
      } catch {
      }
    }

    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc, { preview: false });
    } catch (err) {
      this.post(tab, {
        type: "fileError",
        ...formatOpenFileError(resolved, err, true),
        path: resolved,
      });
    }
  }

  private async handleOpenFileExternal(
    tab: ChatTab,
    filePath: string,
  ): Promise<void> {
    const resolved = this.resolveLocalPath(tab, filePath).path;
    const uri = vscode.Uri.file(resolved);
    try {
      await stat(uri.fsPath);
    } catch (err) {
      this.post(tab, {
        type: "fileError",
        ...formatOpenFileError(uri.fsPath, err, false),
        path: uri.fsPath,
      });
      return;
    }
    try {
      const opened = await openPathExternally(uri.fsPath);
      if (!opened) {
        this.post(tab, {
          type: "fileError",
          message: `Could not open "${basename(uri.fsPath) || uri.fsPath}" in external application`,
          path: uri.fsPath,
          canOpenExternal: false,
          canReveal: true,
        });
      }
    } catch (err) {
      this.post(tab, {
        type: "fileError",
        ...formatOpenFileError(uri.fsPath, err, true),
        canOpenExternal: false,
        canReveal: true,
        path: uri.fsPath,
      });
    }
  }

  private async handleRevealFile(tab: ChatTab, filePath: string): Promise<void> {
    const resolved = this.resolveLocalPath(tab, filePath).path;
    const uri = vscode.Uri.file(resolved);
    try {
      await vscode.commands.executeCommand("revealFileInOS", uri);
    } catch (err) {
      this.post(tab, {
        type: "fileError",
        ...formatOpenFileError(uri.fsPath, err, true),
        path: uri.fsPath,
      });
    }
  }

  private async handleOpenDiff(diff: ToolDiff): Promise<void> {
    const fileName = basename(diff.path) || diff.path;
    const leftUri = this.diffProvider.register(
      fileName,
      "before",
      diff.oldText ?? "",
    );
    const rightUri = this.diffProvider.register(fileName, "after", diff.newText);
    await vscode.commands.executeCommand(
      "vscode.diff",
      leftUri,
      rightUri,
      `${fileName} (Agy Code Diff)`,
    );
  }

  private async handlePermissionRequest(req: AcpPermissionRequest): Promise<void> {
    const tab = this.tabs.get(req.sessionId);
    if (!tab || tab.disposed || (!tab.state.running && !tab.remoteTurnActive)) {
      req.resolve({ outcome: "cancelled" });
      return;
    }

    if (tab.state.currentModeId === BYPASS_MODE_ID) {
      const option = pickAllowOption(req.options);
      if (option) {
        req.resolve({ outcome: "selected", optionId: option.optionId });
        return;
      }
    }

    const token = tab.turnToken;
    let decision: "allow" | "deny" | "ask" = "ask";
    try {
      const config = await readPermissionsConfig(DEFAULT_SETTINGS_PATH);
      decision = evaluatePermission(req.title, req.detail, config);
    } catch {
      decision = "ask";
    }

    if (
      tab.disposed ||
      (!tab.state.running && !tab.remoteTurnActive) ||
      tab.turnToken !== token
    ) {
      req.resolve({ outcome: "cancelled" });
      return;
    }

    if (tab.state.currentModeId === BYPASS_MODE_ID || decision === "allow") {
      const option = pickAllowOption(req.options);
      if (option) {
        req.resolve({ outcome: "selected", optionId: option.optionId });
        return;
      }
    }

    if (decision === "deny") {
      req.resolve({ outcome: "cancelled" });
      return;
    }

    const alwaysAllowRule = req.options.some((opt) => opt.kind === "allow_always")
      ? undefined
      : deriveAlwaysAllowRule(req.title, req.detail);

    const prompt: PermissionPrompt = {
      requestId: req.requestId,
      sessionId: req.sessionId,
      toolCallId: req.toolCallId,
      title: req.title,
      detail: formatPermissionDetail(req.detail),
      options: req.options,
      alwaysAllowRule,
    };
    tab.pendingPermissions.set(req.requestId, {
      resolve: req.resolve,
      prompt,
    });
    tab.state.pendingPermission = prompt;
    this.post(tab, {
      type: "permissionRequest",
      prompt,
    });
    this.syncTabIcon(tab);
    this.maybeNotify(
      "Agy Code — Approval needed",
      req.title?.trim() || tab.state.title?.trim() || "Agent needs your approval",
      tab.state.sessionId,
    );
  }

  private handleElicitationRequest(req: AcpElicitationRequest): void {
    const tab = this.tabs.get(req.sessionId);
    if (!tab || tab.disposed || (!tab.state.running && !tab.remoteTurnActive)) {
      req.resolve({ action: "cancel" });
      return;
    }

    const prompt: ElicitationPrompt = {
      requestId: req.requestId,
      sessionId: req.sessionId,
      toolCallId: req.toolCallId,
      mode: req.mode,
      message: req.message,
      requestedSchema: req.requestedSchema,
    };
    tab.pendingElicitations.set(req.requestId, {
      resolve: req.resolve,
      prompt,
    });
    tab.state.pendingElicitation = prompt;
    this.post(tab, {
      type: "elicitationRequest",
      prompt,
    });
    this.syncTabIcon(tab);
    this.maybeNotify(
      "Agy Code — Input needed",
      req.message?.trim() ||
        tab.state.title?.trim() ||
        "Agent is waiting for your input",
      tab.state.sessionId,
    );
  }

  private handleSessionUpdate(event: AcpSessionUpdateEvent): void {
    const tab = this.tabs.get(event.sessionId);
    if (!tab || tab.disposed) {
      return;
    }
    const update = event.update;
    const kind = asString(update.sessionUpdate);
    if (!kind) {
      return;
    }

    const buffering = Boolean(tab.refreshBuffer);
    const isLive = !tab.replayMode && !buffering;
    const drainingLocalCancel =
      isLive && Boolean(tab.cancellingPrompt) && !tab.activePrompt;
    const ignoringCancelledTurn =
      drainingLocalCancel ||
      (isLive && !tab.state.running && tab.cancelledTurnToken === tab.turnToken);
    switch (kind) {
      case "user_message_chunk": {
        if (drainingLocalCancel) {
          return;
        }
        const delta = extractUpdateText(update);
        const images = extractUpdateImages(update);
        if (!delta && images.length === 0) {
          return;
        }
        if (isLive) {
          tab.cancelledTurnToken = undefined;
          if (!tab.state.running) {
            this.markRemoteTurnActivity(tab);
          }
        }
        const target = tab.refreshBuffer ?? tab.state.messages;
        let removedEmptyAssistant = false;
        if (buffering) {
          tab.refreshAssistantId = undefined;
        } else {
          if (isLive) {
            if (tab.activeAssistantId) {
              const activeIdx = target.findIndex(
                (m) => m.id === tab.activeAssistantId,
              );
              if (activeIdx >= 0 && isEmptyAssistant(target[activeIdx])) {
                target.splice(activeIdx, 1);
                removedEmptyAssistant = true;
              }
            }
            const now = Date.now();
            for (const m of target) {
              if (m.streaming) {
                m.streaming = false;
              }
              finishActiveThought(m, now);
            }
          }
          tab.activeAssistantId = undefined;
        }
        const last = target.at(-1);
        if (!removedEmptyAssistant && last && last.role === "user") {
          if (delta) {
            last.text += delta;
          }
          if (images.length > 0) {
            last.images = mergeImages(last.images, images);
          }
        } else {
          target.push({
            id: randomUUID(),
            role: "user",
            text: delta,
            images: images.length > 0 ? images : undefined,
            timestamp: Date.now(),
          });
          if (!buffering && !tab.replayMode) {
            this.noteMessagesAppended(tab, removedEmptyAssistant ? 0 : 1);
          }
        }
        if (isLive) {
          this.post(tab, { type: "state", state: tab.state });
        }
        return;
      }
      case "agent_message_chunk": {
        if (ignoringCancelledTurn) {
          return;
        }
        const delta = extractUpdateText(update);
        const images = extractUpdateImages(update);
        if (!delta && images.length === 0) {
          return;
        }
        if (isLive && !tab.state.running) {
          this.markRemoteTurnActivity(tab);
        }
        const msg = this.ensureAssistantMessage(tab);
        const now = isLive ? Date.now() : undefined;
        if (delta) {
          msg.text += delta;
          appendTextPart(msg, delta, now);
        }
        if (images.length > 0) {
          if (now !== undefined && !delta) {
            finishActiveThought(msg, now);
          }
          msg.images = mergeImages(msg.images, images);
        }
        if (now !== undefined) {
          if (images.length > 0) {
            this.post(tab, { type: "state", state: tab.state });
          } else if (delta) {
            this.post(tab, {
              type: "streamDelta",
              messageId: msg.id,
              delta,
              timestamp: now,
            });
          }
        }
        return;
      }
      case "agent_thought_chunk": {
        if (ignoringCancelledTurn) {
          return;
        }
        const delta = extractUpdateText(update);
        if (!delta) {
          return;
        }
        if (isLive && !tab.state.running) {
          this.markRemoteTurnActivity(tab);
        }
        const msg = this.ensureAssistantMessage(tab);
        msg.thoughts = (msg.thoughts ?? "") + delta;
        if (isLive) {
          const now = Date.now();
          appendThoughtPart(msg, delta, now);
          this.post(tab, {
            type: "thoughtDelta",
            messageId: msg.id,
            delta,
            timestamp: now,
          });
        } else {
          appendThoughtPart(msg, delta);
        }
        return;
      }
      case "tool_call":
      case "tool_call_update": {
        if (ignoringCancelledTurn) {
          return;
        }
        if (isLive && !tab.state.running) {
          this.markRemoteTurnActivity(tab);
        }
        const msg = this.ensureAssistantMessage(tab);
        const tool = this.upsertToolCall(msg, update, kind === "tool_call_update");
        if (isLive) {
          const now = Date.now();
          appendToolPart(msg, tool.id, now);
          this.post(tab, {
            type: "toolUpdate",
            messageId: msg.id,
            tool,
            timestamp: now,
          });
        } else {
          appendToolPart(msg, tool.id);
        }
        return;
      }
      case "available_commands_update": {
        if (buffering) {
          return;
        }
        const commands = parseSlashCommands(update.availableCommands);
        tab.state.commands = commands;
        if (!tab.replayMode) {
          this.post(tab, { type: "commandsUpdated", commands });
        }
        return;
      }
      case "current_mode_update": {
        if (buffering) {
          return;
        }
        const modeId =
          asString(update.currentModeId) ?? asString(update.modeId);
        if (!modeId) {
          return;
        }
        const nextModeId =
          tab.state.currentModeId === BYPASS_MODE_ID && modeId === "auto"
            ? BYPASS_MODE_ID
            : modeId;
        tab.state.currentModeId = nextModeId;
        tab.state.configOptions = setModeConfigValue(
          tab.state.configOptions,
          nextModeId,
        );
        if (!tab.replayMode) {
          this.post(tab, {
            type: "configUpdated",
            configOptions: tab.state.configOptions,
            modes: tab.state.modes,
            currentModeId: nextModeId,
          });
        }
        return;
      }
      case "config_option_update": {
        if (buffering) {
          return;
        }
        const rawOptions = normalizeConfigOptions(update.configOptions);
        const preserveBypass = tab.state.currentModeId === BYPASS_MODE_ID;
        const configOptions = withBypassConfigOptions(
          rawOptions,
          preserveBypass,
        );
        tab.state.configOptions = configOptions;
        tab.state.modes = withBypassMode(tab.state.modes);
        const modeOpt = configOptions.find(isModeConfigOption);
        if (modeOpt?.currentValue) {
          tab.state.currentModeId = modeOpt.currentValue;
        }
        if (!tab.replayMode) {
          this.post(tab, {
            type: "configUpdated",
            configOptions,
            modes: tab.state.modes.length > 0 ? tab.state.modes : undefined,
            currentModeId: tab.state.currentModeId || undefined,
          });
        }
        return;
      }
      case "usage_update": {
        if (buffering) {
          return;
        }
        const used = asNumber(update.used) ?? 0;
        const size = asNumber(update.size) ?? 0;
        const cost =
          update.cost && typeof update.cost === "object"
            ? (update.cost as Record<string, unknown>)
            : undefined;
        const usage: Usage = {
          used,
          size,
          costAmount: asNumber(cost?.amount),
          costCurrency: asString(cost?.currency),
        };
        tab.state.usage = usage;
        if (!tab.replayMode) {
          this.post(tab, { type: "usageUpdated", usage });
        }
        return;
      }
      case "session_info_update": {
        if (buffering) {
          return;
        }
        const updatedAt = asString(update.updatedAt);
        const title = asString(update.title);
        if (title && !this.sidebar.getCustomTitle(event.sessionId)) {
          tab.state.title = title;
          tab.panel.title = title;
          this.sidebar.updateSessionTitle(event.sessionId, title);
          this.syncOpenTabs();
        } else if (updatedAt) {
          this.sidebar.touchSession(event.sessionId);
        }
        return;
      }
    }
  }

  private ensureAssistantMessage(tab: ChatTab): ChatMessage {
    const buffering = Boolean(tab.refreshBuffer);
    const messages = tab.refreshBuffer ?? tab.state.messages;
    const assistantId = buffering
      ? tab.refreshAssistantId
      : tab.activeAssistantId;
    if (assistantId) {
      const active = messages.find((m) => m.id === assistantId);
      if (active) {
        return active;
      }
    }
    const last = messages.at(-1);
    if (
      last &&
      last.role === "assistant" &&
      (tab.replayMode || buffering || last.streaming)
    ) {
      if (buffering) {
        tab.refreshAssistantId = last.id;
      } else {
        tab.activeAssistantId = last.id;
      }
      return last;
    }
    const msg: ChatMessage = {
      id: randomUUID(),
      role: "assistant",
      text: "",
      timestamp: Date.now(),
      streaming: !tab.replayMode && !buffering,
    };
    messages.push(msg);
    if (buffering) {
      tab.refreshAssistantId = msg.id;
    } else {
      if (!tab.replayMode) {
        this.noteMessagesAppended(tab, 1);
      }
      tab.activeAssistantId = msg.id;
    }
    return msg;
  }

  private upsertToolCall(
    msg: ChatMessage,
    update: Record<string, unknown>,
    isPatch: boolean,
  ): ToolCall {
    if (!msg.tools) {
      msg.tools = [];
    }
    const id =
      asString(update.toolCallId) ?? asString(update.id) ?? randomUUID();
    const existing = msg.tools.find((t) => t.id === id);
    const parsedContent = parseToolContent(update.content);
    const locations = parseLocations(update.locations);
    const rawInput = formatPayload(update.rawInput);
    const rawOutput = formatPayload(update.rawOutput) ?? parsedContent.text;

    if (existing) {
      const title = asString(update.title);
      if (title) {
        existing.title = title;
      }
      const kind = asString(update.kind);
      if (kind) {
        existing.kind = kind;
      }
      if (update.status !== undefined) {
        existing.status = normalizeToolStatus(update.status);
      }
      if (rawInput !== undefined) {
        existing.input = rawInput;
      }
      if (rawOutput !== undefined) {
        existing.output = rawOutput;
      }
      if (locations) {
        existing.locations = locations;
      }
      if (parsedContent.diff) {
        existing.diff = parsedContent.diff;
      }
      if (parsedContent.images) {
        existing.images = mergeImages(existing.images, parsedContent.images);
      }
      return { ...existing };
    }

    const tool: ToolCall = {
      id,
      title: asString(update.title) ?? asString(update.kind) ?? "Tool",
      kind: asString(update.kind),
      status: isPatch
        ? normalizeToolStatus(update.status)
        : normalizeToolStatus(update.status ?? "pending"),
      input: rawInput,
      output: rawOutput,
      locations,
      diff: parsedContent.diff,
      images: parsedContent.images,
    };
    msg.tools.push(tool);
    return { ...tool };
  }
}
