export interface ConfigChoice {
  value: string;
  name: string;
  description?: string;
}

export interface ConfigOption {
  id: string;
  name: string;
  category?: string;
  description?: string;
  type?: string;
  currentValue: string;
  options: ConfigChoice[];
}

export interface ModeOption {
  id: string;
  name: string;
  description?: string;
}

export interface SlashCommand {
  name: string;
  description?: string;
  inputHint?: string;
}

export interface Usage {
  used: number;
  size: number;
  costAmount?: number;
  costCurrency?: string;
}

export interface TurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  totalTokens?: number;
}

export interface SessionSummary {
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt: string;
}

export interface Attachment {
  id: string;
  name: string;
  path?: string;
  mimeType: string;
  kind: "file" | "image";
  content?: string;
  size?: number;
}

export interface SelectionContext {
  filePath: string;
  fileName: string;
  startLine: number;
  endLine: number;
  lineCount: number;
  text: string;
  languageId: string;
}

export interface ToolLocation {
  path: string;
  line?: number;
}

export interface ToolDiff {
  path: string;
  oldText?: string;
  newText: string;
}

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

export interface InlineImage {
  id: string;
  mimeType: string;
  data: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  title: string;
  kind?: string;
  status: ToolStatus;
  input?: string;
  output?: string;
  locations?: ToolLocation[];
  diff?: ToolDiff;
  images?: InlineImage[];
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface PermissionAutoRule {
  scope: "mcp" | "command";
  pattern: string;
}

export interface PermissionPrompt {
  requestId: string;
  sessionId: string;
  toolCallId?: string;
  title: string;
  detail?: string;
  options: PermissionOption[];
  alwaysAllowRule?: PermissionAutoRule;
}

export interface ElicitationEnumOption {
  const: string;
  title: string;
}

export interface ElicitationMultiSelectItems {
  anyOf?: ElicitationEnumOption[];
  enum?: string[];
}

export interface ElicitationProperty {
  type: string;
  title?: string;
  description?: string;
  oneOf?: ElicitationEnumOption[];
  enum?: string[];
  items?: ElicitationMultiSelectItems;
}

export interface ElicitationSchema {
  type: string;
  properties: Record<string, ElicitationProperty>;
  required?: string[];
}

export interface ElicitationPrompt {
  requestId: string;
  sessionId: string;
  toolCallId?: string;
  mode: string;
  message: string;
  requestedSchema: ElicitationSchema;
}

export type ElicitationAction = "accept" | "decline" | "cancel";

export interface ElicitationResult {
  action: ElicitationAction;
  content?: Record<string, unknown>;
}

export interface ElicitationAnswer {
  question: string;
  answer: string;
}

export type NoticeTone = "success" | "error";

export interface NoticeAction {
  id: "continue";
  label: string;
}

export type MessagePart =
  | { type: "thought"; text: string; startedAt?: number; durationMs?: number }
  | { type: "text"; text: string }
  | { type: "tool"; toolCallId: string };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "notice";
  tone?: NoticeTone;
  action?: NoticeAction;
  text: string;
  thoughts?: string;
  parts?: MessagePart[];
  attachments?: Attachment[];
  selection?: SelectionContext;
  masked?: string[];
  tools?: ToolCall[];
  images?: InlineImage[];
  answers?: ElicitationAnswer[];
  turnUsage?: TurnUsage;
  timestamp: number;
  streaming?: boolean;
}

export type SessionTabStatus = "idle" | "running" | "unread";

export interface SidebarSession {
  sessionId: string;
  title: string;
  updatedAt: string;
  active: boolean;
  running: boolean;
  tabStatus?: SessionTabStatus;
  archived: boolean;
  pinned?: boolean;
}

export type QueueBehavior = "queue" | "interrupt";

export interface QueuedPrompt {
  id: string;
  text: string;
  attachments: Attachment[];
  selection?: SelectionContext;
}

export interface ChatState {
  sessionId: string;
  title: string;
  cwd: string;
  messages: ChatMessage[];
  queued: QueuedPrompt[];
  queueBehavior?: QueueBehavior;
  running: boolean;
  loading?: boolean;
  revealLabel?: string;
  configOptions: ConfigOption[];
  modes: ModeOption[];
  currentModeId: string;
  commands: SlashCommand[];
  usage?: Usage;
  selection?: SelectionContext;
  pendingPermission?: PermissionPrompt;
  pendingElicitation?: ElicitationPrompt;
  error?: string;
  totalMessages?: number;
  hasOlderMessages?: boolean;
}

export interface PersistedWebviewState {
  sessionId?: string;
  title?: string;
  cwd?: string;
  draft?: string;
}

export type ServerStatus = "idle" | "starting" | "ready" | "error";

export type AuthLoginMode = "browser" | "code";

export type AuthUiState =
  | { status: "idle"; account?: string }
  | { status: "required"; message?: string }
  | { status: "waiting"; mode: AuthLoginMode; url?: string; message?: string }
  | { status: "error"; message: string; mode?: AuthLoginMode };

export interface AuthMethod {
  id: string;
  name?: string;
  description?: string;
}

export type HostToChatMessage =
  | { type: "init"; state: ChatState }
  | { type: "state"; state: ChatState }
  | {
      type: "olderMessages";
      messages: ChatMessage[];
      hasOlderMessages: boolean;
      totalMessages: number;
    }
  | { type: "streamDelta"; messageId: string; delta: string; timestamp?: number }
  | { type: "thoughtDelta"; messageId: string; delta: string; timestamp?: number }
  | { type: "toolUpdate"; messageId: string; tool: ToolCall; timestamp?: number }
  | { type: "permissionRequest"; prompt: PermissionPrompt }
  | { type: "permissionResolved"; requestId: string }
  | { type: "elicitationRequest"; prompt: ElicitationPrompt }
  | { type: "elicitationResolved"; requestId: string }
  | { type: "selectionChanged"; selection: SelectionContext | null }
  | { type: "attachmentAdded"; attachments: Attachment[] }
  | { type: "commandsUpdated"; commands: SlashCommand[] }
  | {
      type: "configUpdated";
      configOptions: ConfigOption[];
      modes?: ModeOption[];
      currentModeId?: string;
    }
  | { type: "usageUpdated"; usage: Usage }
  | { type: "focusComposer" }
  | { type: "error"; message: string }
  | {
      type: "fileError";
      message: string;
      path: string;
      canOpenExternal?: boolean;
      canReveal?: boolean;
    }
  | { type: "turnDone"; messageId?: string; stopReason?: string; usage?: TurnUsage }
  | { type: "modalData"; data: ModalData }
  | {
      type: "modalError";
      kind: BuiltinModalKind;
      message: string;
      action?: ModalErrorAction;
    }
  | {
      type: "imageResolved";
      src: string;
      dataUrl?: string;
      error?: string;
      version?: string;
      unchanged?: boolean;
      epoch?: number;
    }
  | { type: "clipboardText"; text: string }
  | { type: "imageCopied"; ok: boolean; error?: string }
  | { type: "authState"; auth: AuthUiState };

export type BuiltinModalKind =
  | "permissions"
  | "mcp"
  | "plugins"
  | "models"
  | "usage"
  | "settings"
  | "remote"
  | "artifact"
  | "help";

export type ModalErrorAction = "reloadWindow";

export type LoadableModalKind = Exclude<BuiltinModalKind, "models" | "help">;

export type PermissionRuleBucket = "allow" | "ask" | "deny";

export interface PermissionsConfig {
  allow: string[];
  ask: string[];
  deny: string[];
  allowNonWorkspaceAccess: boolean;
  enableTerminalSandbox: boolean;
  settingsPath: string;
}

export interface McpServer {
  name: string;
  type: string;
  enabled: boolean;
  target: string;
}

export interface PluginEntry {
  name: string;
  displayName?: string;
  version?: string;
  description?: string;
  enabled: boolean;
}

export interface ExtensionSettings {
  defaultMode: string;
  queueBehavior: QueueBehavior;
  notifications: boolean;
  maskSensitiveData: boolean;
  useProxy: boolean;
  proxyEnvPath: string;
  binaryPath: string;
}

export type ExtensionSettingKey =
  | "defaultMode"
  | "queueBehavior"
  | "notifications"
  | "maskSensitiveData"
  | "useProxy";

export interface RemoteControlStatus {
  running: boolean;
  statusText: string;
  instanceName?: string;
  dashboardUrl: string;
  rawOutput?: string;
  error?: string;
}

export interface ArtifactEntry {
  name: string;
  title: string;
  summary?: string;
  path: string;
  size: number;
  mtimeMs: number;
}

export type ModalData =
  | { kind: "permissions"; permissions: PermissionsConfig }
  | { kind: "mcp"; servers: McpServer[]; configPath: string }
  | { kind: "plugins"; plugins: PluginEntry[] }
  | { kind: "usage"; groups: QuotaGroup[] }
  | {
      kind: "settings";
      settings: ExtensionSettings;
      settingsPath: string;
      mcpConfigPath: string;
    }
  | { kind: "remote"; data: RemoteControlStatus }
  | { kind: "artifact"; sessionId: string; dir: string; items: ArtifactEntry[] };

export type ChatToHostMessage =
  | { type: "ready" }
  | {
      type: "send";
      text: string;
      attachments: Attachment[];
      selection?: SelectionContext;
      clientId?: string;
    }
  | { type: "cancel" }
  | { type: "setConfig"; configId: string; value: string }
  | { type: "setMode"; modeId: string }
  | {
      type: "resolvePermission";
      requestId: string;
      optionId?: string;
      cancelled?: boolean;
      alwaysAllow?: boolean;
    }
  | {
      type: "resolveElicitation";
      requestId: string;
      action: ElicitationAction;
      content?: Record<string, unknown>;
    }
  | { type: "pickFiles" }
  | { type: "pickImages" }
  | { type: "attachUris"; uris: string[] }
  | { type: "openFile"; path: string; line?: number }
  | { type: "openFileExternal"; path: string }
  | { type: "revealFile"; path: string }
  | { type: "copyFilePath"; path: string }
  | { type: "openDiff"; diff: ToolDiff }
  | { type: "newSession" }
  | { type: "copyText"; text: string }
  | { type: "readClipboard" }
  | { type: "copyImage"; dataUrl?: string; filePath?: string }
  | { type: "dismissSelection" }
  | { type: "removeQueued"; id: string }
  | { type: "sendQueuedNow"; id: string }
  | { type: "noticeAction"; messageId: string; actionId: "continue" }
  | { type: "loadModal"; kind: LoadableModalKind }
  | { type: "addPermissionRule"; bucket: PermissionRuleBucket; rule: string }
  | { type: "removePermissionRule"; bucket: PermissionRuleBucket; rule: string }
  | {
      type: "setPermissionFlag";
      flag: "allowNonWorkspaceAccess" | "enableTerminalSandbox";
      value: boolean;
    }
  | { type: "toggleMcp"; name: string; enabled: boolean }
  | {
      type: "addMcp";
      name: string;
      transport: "stdio" | "http";
      target: string;
      args: string[];
    }
  | { type: "removeMcp"; name: string }
  | { type: "togglePlugin"; name: string; enabled: boolean }
  | {
      type: "updateSetting";
      key: ExtensionSettingKey;
      value: string | boolean;
    }
  | { type: "openVsCodeSettings" }
  | { type: "reloadWindow" }
  | { type: "restartServer" }
  | { type: "resolveImage"; src: string; version?: string; epoch?: number }
  | { type: "startRemote"; name?: string; sessionOnly?: boolean }
  | { type: "restartRemote" }
  | { type: "stopRemote" }
  | { type: "openUrl"; url: string }
  | { type: "openArtifact"; path: string; mode: "preview" | "source" }
  | { type: "startLogin"; mode: AuthLoginMode }
  | { type: "submitAuthCode"; code: string }
  | { type: "cancelLogin" }
  | { type: "checkAuthStatus" }
  | { type: "loadOlderMessages"; beforeId?: string; limit?: number };

export interface QuotaBucket {
  id: string;
  window: "5h" | "weekly" | string;
  remainingPercent: number;
  resetTime?: string;
  description?: string;
}

export interface QuotaGroup {
  name: string;
  buckets: QuotaBucket[];
}

export type HostToSidebarMessage =
  | { type: "sessions"; sessions: SidebarSession[]; loading?: boolean }
  | { type: "quota"; groups: QuotaGroup[]; loading?: boolean; error?: string }
  | { type: "error"; message: string }
  | { type: "status"; status: ServerStatus; message?: string }
  | { type: "authState"; auth: AuthUiState };

export type SidebarToHostMessage =
  | { type: "ready" }
  | { type: "newSession" }
  | { type: "openSession"; sessionId: string }
  | { type: "archiveSession"; sessionId: string }
  | { type: "unarchiveSession"; sessionId: string }
  | { type: "pinSession"; sessionId: string }
  | { type: "unpinSession"; sessionId: string }
  | { type: "renameSession"; sessionId: string; title: string }
  | { type: "deleteSession"; sessionId: string }
  | { type: "restartServer" }
  | { type: "refreshQuota" }
  | { type: "startLogin"; mode?: AuthLoginMode }
  | { type: "openLogin" }
  | { type: "cancelLogin" };

function arePartsEquivalent(
  a: MessagePart[] | undefined,
  b: MessagePart[] | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB || Boolean(a) !== Boolean(b)) {
    return false;
  }
  if (!a || !b) {
    return true;
  }
  for (let i = 0; i < lenA; i++) {
    const pa = a[i];
    const pb = b[i];
    if (pa.type !== pb.type) {
      return false;
    }
    if (pa.type === "tool" && pb.type === "tool") {
      if (pa.toolCallId !== pb.toolCallId) {
        return false;
      }
    } else if (pa.type === "thought" && pb.type === "thought") {
      if (
        pa.text !== pb.text ||
        pa.startedAt !== pb.startedAt ||
        pa.durationMs !== pb.durationMs
      ) {
        return false;
      }
    } else if (pa.type === "text" && pb.type === "text") {
      if (pa.text !== pb.text) {
        return false;
      }
    }
  }
  return true;
}

function areToolsEquivalent(
  a: ToolCall[] | undefined,
  b: ToolCall[] | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) {
    return false;
  }
  if (!a || !b) {
    return true;
  }
  for (let i = 0; i < lenA; i++) {
    const ta = a[i];
    const tb = b[i];
    if (ta === tb) {
      continue;
    }
    if (
      ta.id !== tb.id ||
      ta.title !== tb.title ||
      ta.kind !== tb.kind ||
      ta.status !== tb.status ||
      ta.input !== tb.input ||
      ta.output !== tb.output ||
      (ta.locations?.length ?? 0) !== (tb.locations?.length ?? 0) ||
      (ta.images?.length ?? 0) !== (tb.images?.length ?? 0) ||
      ta.diff?.path !== tb.diff?.path ||
      ta.diff?.oldText !== tb.diff?.oldText ||
      ta.diff?.newText !== tb.diff?.newText
    ) {
      return false;
    }
  }
  return true;
}

function areImagesEquivalent(
  a: InlineImage[] | undefined,
  b: InlineImage[] | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) {
    return false;
  }
  if (!a || !b) {
    return true;
  }
  for (let i = 0; i < lenA; i++) {
    const ia = a[i];
    const ib = b[i];
    if (
      ia.id !== ib.id ||
      ia.mimeType !== ib.mimeType ||
      ia.data.length !== ib.data.length ||
      ia.name !== ib.name
    ) {
      return false;
    }
  }
  return true;
}

function areAttachmentsEquivalent(
  a: Attachment[] | undefined,
  b: Attachment[] | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) {
    return false;
  }
  if (!a || !b) {
    return true;
  }
  for (let i = 0; i < lenA; i++) {
    const aa = a[i];
    const ab = b[i];
    if (
      aa.id !== ab.id ||
      aa.name !== ab.name ||
      aa.path !== ab.path ||
      aa.mimeType !== ab.mimeType ||
      aa.kind !== ab.kind ||
      aa.size !== ab.size
    ) {
      return false;
    }
  }
  return true;
}

function areAnswersEquivalent(
  a: ElicitationAnswer[] | undefined,
  b: ElicitationAnswer[] | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) {
    return false;
  }
  if (!a || !b) {
    return true;
  }
  for (let i = 0; i < lenA; i++) {
    if (a[i].question !== b[i].question || a[i].answer !== b[i].answer) {
      return false;
    }
  }
  return true;
}

function areStringArraysEquivalent(
  a: string[] | undefined,
  b: string[] | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) {
    return false;
  }
  if (!a || !b) {
    return true;
  }
  for (let i = 0; i < lenA; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function areTurnUsageEquivalent(
  a: TurnUsage | undefined,
  b: TurnUsage | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.inputTokens === b.inputTokens &&
    a.outputTokens === b.outputTokens &&
    a.thoughtTokens === b.thoughtTokens &&
    a.cachedReadTokens === b.cachedReadTokens &&
    a.cachedWriteTokens === b.cachedWriteTokens &&
    a.totalTokens === b.totalTokens
  );
}

export function areMessagesEquivalent(a: ChatMessage, b: ChatMessage): boolean {
  if (a === b) {
    return true;
  }
  if (
    a.id !== b.id ||
    a.role !== b.role ||
    a.tone !== b.tone ||
    a.text !== b.text ||
    a.thoughts !== b.thoughts ||
    Boolean(a.streaming) !== Boolean(b.streaming) ||
    a.timestamp !== b.timestamp ||
    a.action?.id !== b.action?.id ||
    a.action?.label !== b.action?.label ||
    a.selection?.filePath !== b.selection?.filePath ||
    a.selection?.startLine !== b.selection?.startLine ||
    a.selection?.endLine !== b.selection?.endLine ||
    a.selection?.text !== b.selection?.text
  ) {
    return false;
  }
  return (
    arePartsEquivalent(a.parts, b.parts) &&
    areToolsEquivalent(a.tools, b.tools) &&
    areImagesEquivalent(a.images, b.images) &&
    areAttachmentsEquivalent(a.attachments, b.attachments) &&
    areStringArraysEquivalent(a.masked, b.masked) &&
    areAnswersEquivalent(a.answers, b.answers) &&
    areTurnUsageEquivalent(a.turnUsage, b.turnUsage)
  );
}

export function reconcileMessages(
  current: ChatMessage[],
  incoming: ChatMessage[],
): ChatMessage[] {
  if (current.length === 0) {
    return incoming.length === 0 ? current : [...incoming];
  }
  const byId = new Map<string, ChatMessage>();
  for (const msg of current) {
    byId.set(msg.id, msg);
  }
  let allSameOrderAndRef = current.length === incoming.length;
  const next: ChatMessage[] = new Array(incoming.length);
  for (let i = 0; i < incoming.length; i++) {
    const inc = incoming[i];
    const prev = byId.get(inc.id);
    const chosen = prev && areMessagesEquivalent(prev, inc) ? prev : inc;
    next[i] = chosen;
    if (allSameOrderAndRef && chosen !== current[i]) {
      allSameOrderAndRef = false;
    }
  }
  return allSameOrderAndRef ? current : next;
}

export function reconcileChatState(
  target: ChatState,
  incoming: ChatState,
): void {
  const sameSession =
    Boolean(target.sessionId) && target.sessionId === incoming.sessionId;

  if (target.sessionId !== incoming.sessionId) {
    target.sessionId = incoming.sessionId;
  }
  if (target.title !== incoming.title) {
    target.title = incoming.title;
  }
  if (target.cwd !== incoming.cwd) {
    target.cwd = incoming.cwd;
  }
  if (target.queueBehavior !== incoming.queueBehavior) {
    target.queueBehavior = incoming.queueBehavior;
  }
  if (target.running !== incoming.running) {
    target.running = incoming.running;
  }
  if (target.loading !== incoming.loading) {
    target.loading = incoming.loading;
  }
  if (target.revealLabel !== incoming.revealLabel) {
    target.revealLabel = incoming.revealLabel;
  }
  if (target.currentModeId !== incoming.currentModeId) {
    target.currentModeId = incoming.currentModeId;
  }
  if (target.error !== incoming.error) {
    target.error = incoming.error;
  }
  if (target.totalMessages !== incoming.totalMessages) {
    target.totalMessages = incoming.totalMessages;
  }
  if (target.hasOlderMessages !== incoming.hasOlderMessages) {
    target.hasOlderMessages = incoming.hasOlderMessages;
  }

  target.queued = incoming.queued;
  target.configOptions = incoming.configOptions;
  target.modes = incoming.modes;
  target.commands = incoming.commands;
  target.usage = incoming.usage;
  target.selection = incoming.selection;
  target.pendingPermission = incoming.pendingPermission;
  target.pendingElicitation = incoming.pendingElicitation;

  if (!sameSession) {
    target.messages = [...incoming.messages];
  } else {
    const nextMessages = reconcileMessages(target.messages, incoming.messages);
    if (nextMessages !== target.messages) {
      target.messages = nextMessages;
    }
  }
}
