import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import * as vscode from "vscode";
import {
  buildAgyEnv,
  DEFAULT_NO_PROXY,
  expandHome,
  formatSpawnError,
  needsWindowsShell,
  resolveAgyBinary,
} from "./proxy";
import type {
  ArtifactEntry,
  ExtensionSettingKey,
  ExtensionSettings,
  McpServer,
  ModalErrorAction,
  PermissionRuleBucket,
  PermissionsConfig,
  PluginEntry,
  QueueBehavior,
  RemoteControlStatus,
} from "./types";

const execFileAsync = promisify(execFile);

const CLI_TIMEOUT_MS = 15_000;
const CLI_MAX_BUFFER = 1024 * 1024;

export const DEFAULT_SETTINGS_PATH = expandHome(
  "~/.gemini/antigravity-cli/settings.json",
);
export const DEFAULT_MCP_CONFIG_PATH = expandHome(
  "~/.gemini/config/mcp_config.json",
);
export const DEFAULT_BRAIN_ROOT = expandHome("~/.gemini/antigravity-cli/brain");
export const REMOTE_DASHBOARD_URL = "https://antigravity.google";

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9._-]+$/;
const ARTIFACT_HEAD_BYTES = 4096;
const ARTIFACT_SUMMARY_MAX = 160;
const RESOLVED_ARTIFACT_RE = /\.resolved(?:\.|$)/i;
const SKIPPABLE_STAT_CODES = new Set([
  "ENOENT",
  "EACCES",
  "EPERM",
  "EBUSY",
  "EISDIR",
]);
const SKIPPABLE_READ_CODES = new Set(["EACCES", "EPERM", "EBUSY"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

function toPermissionsConfig(
  raw: Record<string, unknown>,
  settingsPath: string,
): PermissionsConfig {
  const perms = isRecord(raw.permissions) ? raw.permissions : undefined;
  return {
    allow: toStringArray(perms?.allow),
    ask: toStringArray(perms?.ask),
    deny: toStringArray(perms?.deny),
    allowNonWorkspaceAccess: Boolean(raw.allowNonWorkspaceAccess),
    enableTerminalSandbox: Boolean(raw.enableTerminalSandbox),
    settingsPath,
  };
}

async function readRawSettings(
  settingsPath: string,
): Promise<Record<string, unknown>> {
  let content: string;
  try {
    content = await readFile(settingsPath, "utf8");
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      err.code === "ENOENT"
    ) {
      return {};
    }
    throw err;
  }

  const trimmed = content.trim();
  if (!trimmed) {
    return {};
  }

  const parsed: unknown = JSON.parse(trimmed);
  if (!isRecord(parsed)) {
    throw new Error(`Expected JSON object in ${settingsPath}`);
  }
  return parsed;
}

async function writeRawSettings(
  settingsPath: string,
  data: Record<string, unknown>,
): Promise<void> {
  await mkdir(dirname(settingsPath), { recursive: true });
  const tmpPath = `${settingsPath}.${randomUUID()}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  try {
    await writeFile(tmpPath, payload, "utf8");
    await rename(tmpPath, settingsPath);
  } catch (err) {
    try {
      await unlink(tmpPath);
    } catch {
      return Promise.reject(err);
    }
    throw err;
  }
}

export function parseMcpListOutput(raw: string): McpServer[] {
  const servers: McpServer[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    if (
      /^NAME\s+TYPE\s+STATUS(?:\s|$)/i.test(line) ||
      /^no\s+mcp\s+servers\b/i.test(line)
    ) {
      continue;
    }
    const match = line.match(/^(\S+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/);
    if (!match) {
      continue;
    }
    const [, name, type, rawStatus, rawTarget] = match;
    const status = rawStatus.toLowerCase();
    if (status !== "enabled" && status !== "disabled") {
      continue;
    }
    servers.push({
      name,
      type,
      enabled: status === "enabled",
      target: (rawTarget ?? "").trim(),
    });
  }
  return servers;
}

function parseJsonArray(raw: string): unknown[] | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    for (
      let start = trimmed.indexOf("[");
      start >= 0;
      start = trimmed.indexOf("[", start + 1)
    ) {
      if (!/^\[\s*(?:\]|\{)/.test(trimmed.slice(start, start + 16))) {
        continue;
      }
      for (
        let end = trimmed.lastIndexOf("]");
        end > start;
        end = trimmed.lastIndexOf("]", end - 1)
      ) {
        try {
          const parsed: unknown = JSON.parse(trimmed.slice(start, end + 1));
          if (Array.isArray(parsed)) {
            return parsed;
          }
        } catch {
          continue;
        }
      }
    }
    return undefined;
  }
}

export function parsePluginListOutput(raw: string): PluginEntry[] {
  const parsed = parseJsonArray(raw);
  if (!parsed) {
    return [];
  }

  const plugins: PluginEntry[] = [];
  for (const entry of parsed) {
    if (!isRecord(entry) || typeof entry.name !== "string" || !entry.name) {
      continue;
    }
    const plugin: PluginEntry = {
      name: entry.name,
      enabled: Boolean(entry.enabled),
    };
    if (typeof entry.displayName === "string" && entry.displayName) {
      plugin.displayName = entry.displayName;
    }
    if (typeof entry.version === "string" && entry.version) {
      plugin.version = entry.version;
    }
    if (typeof entry.description === "string" && entry.description) {
      plugin.description = entry.description;
    }
    plugins.push(plugin);
  }
  return plugins;
}

export async function readPermissionsConfig(
  settingsPath: string = DEFAULT_SETTINGS_PATH,
): Promise<PermissionsConfig> {
  const raw = await readRawSettings(settingsPath);
  return toPermissionsConfig(raw, settingsPath);
}

export async function addPermissionRule(
  settingsPath: string,
  bucket: PermissionRuleBucket,
  rule: string,
): Promise<PermissionsConfig> {
  const trimmed = rule.trim();
  const raw = await readRawSettings(settingsPath);
  if (!trimmed) {
    return toPermissionsConfig(raw, settingsPath);
  }

  const perms = isRecord(raw.permissions) ? { ...raw.permissions } : {};
  const list = toStringArray(perms[bucket]);
  if (list.includes(trimmed)) {
    return toPermissionsConfig(raw, settingsPath);
  }

  perms[bucket] = [...list, trimmed];
  const next = { ...raw, permissions: perms };
  await writeRawSettings(settingsPath, next);
  return toPermissionsConfig(next, settingsPath);
}

export async function removePermissionRule(
  settingsPath: string,
  bucket: PermissionRuleBucket,
  rule: string,
): Promise<PermissionsConfig> {
  const raw = await readRawSettings(settingsPath);
  const perms = isRecord(raw.permissions) ? { ...raw.permissions } : {};
  const list = toStringArray(perms[bucket]);
  const filtered = list.filter((entry) => entry !== rule);
  if (filtered.length === list.length) {
    return toPermissionsConfig(raw, settingsPath);
  }

  perms[bucket] = filtered;
  const next = { ...raw, permissions: perms };
  await writeRawSettings(settingsPath, next);
  return toPermissionsConfig(next, settingsPath);
}

export async function setPermissionFlag(
  settingsPath: string,
  flag: "allowNonWorkspaceAccess" | "enableTerminalSandbox",
  value: boolean,
): Promise<PermissionsConfig> {
  const raw = await readRawSettings(settingsPath);
  const next = { ...raw, [flag]: value };
  await writeRawSettings(settingsPath, next);
  return toPermissionsConfig(next, settingsPath);
}

async function runAgy(
  args: string[],
  output?: vscode.OutputChannel,
): Promise<string> {
  const cfg = vscode.workspace.getConfiguration("agyCode");
  const binaryPath = resolveAgyBinary(cfg.get<string>("binaryPath", ""));
  const proxyEnvPath = cfg.get<string>("proxyEnvPath", "");
  const useProxy = cfg.get<boolean>("useProxy", false);
  const noProxy = cfg.get<string>("noProxy", DEFAULT_NO_PROXY);

  const env = buildAgyEnv({
    useProxy,
    proxyEnvPath,
    noProxy,
    warn: (message) => output?.appendLine(`[warn] ${message}`),
  });

  try {
    const { stdout } = await execFileAsync(binaryPath, args, {
      env,
      timeout: CLI_TIMEOUT_MS,
      maxBuffer: CLI_MAX_BUFFER,
      windowsHide: true,
      shell: needsWindowsShell(binaryPath),
    });
    return stdout;
  } catch (err) {
    const stderr =
      err &&
      typeof err === "object" &&
      "stderr" in err &&
      typeof err.stderr === "string"
        ? err.stderr.trim()
        : "";
    if (stderr) {
      throw new Error(stderr);
    }
    const stdout =
      err &&
      typeof err === "object" &&
      "stdout" in err &&
      typeof err.stdout === "string"
        ? err.stdout.trim()
        : "";
    if (stdout) {
      throw new Error(stdout);
    }
    throw new Error(formatSpawnError(err, binaryPath));
  }
}

export async function listMcpServers(
  output?: vscode.OutputChannel,
): Promise<McpServer[]> {
  const stdout = await runAgy(["mcp", "list"], output);
  return parseMcpListOutput(stdout);
}

export async function toggleMcpServer(
  name: string,
  enabled: boolean,
  output?: vscode.OutputChannel,
): Promise<McpServer[]> {
  await runAgy(["mcp", enabled ? "enable" : "disable", name], output);
  return listMcpServers(output);
}

export async function addMcpServer(
  name: string,
  transport: "stdio" | "http",
  target: string,
  args: string[],
  output?: vscode.OutputChannel,
): Promise<McpServer[]> {
  const trimmedName = name.trim();
  const trimmedTarget = target.trim();
  if (!trimmedName || !trimmedTarget) {
    throw new Error("Server name and command or URL are required.");
  }
  const extraArgs = args.map((arg) => arg.trim()).filter(Boolean);
  await runAgy(
    ["mcp", "add", "-t", transport, trimmedName, trimmedTarget, ...extraArgs],
    output,
  );
  return listMcpServers(output);
}

export async function removeMcpServer(
  name: string,
  output?: vscode.OutputChannel,
): Promise<McpServer[]> {
  await runAgy(["mcp", "remove", name], output);
  return listMcpServers(output);
}

export async function listPlugins(
  output?: vscode.OutputChannel,
): Promise<PluginEntry[]> {
  const stdout = await runAgy(["plugin", "list", "--json"], output);
  return parsePluginListOutput(stdout);
}

export async function togglePlugin(
  name: string,
  enabled: boolean,
  output?: vscode.OutputChannel,
): Promise<PluginEntry[]> {
  await runAgy(["plugin", enabled ? "enable" : "disable", name], output);
  return listPlugins(output);
}

export function readQueueBehavior(): QueueBehavior {
  const value = vscode.workspace
    .getConfiguration("agyCode")
    .get<string>("queueBehavior", "interrupt");
  return value === "queue" ? "queue" : "interrupt";
}

export function readExtensionSettings(): ExtensionSettings {
  const cfg = vscode.workspace.getConfiguration("agyCode");
  return {
    defaultMode: cfg.get<string>("defaultMode", "auto"),
    queueBehavior: readQueueBehavior(),
    notifications: cfg.get<boolean>("notifications", true),
    maskSensitiveData: cfg.get<boolean>("maskSensitiveData", false),
    useProxy: cfg.get<boolean>("useProxy", false),
    proxyEnvPath: cfg.get<string>("proxyEnvPath", ""),
    binaryPath: resolveAgyBinary(cfg.get<string>("binaryPath", "")),
  };
}

export async function updateExtensionSetting(
  key: ExtensionSettingKey,
  value: string | boolean,
): Promise<ExtensionSettings> {
  const cfg = vscode.workspace.getConfiguration("agyCode");
  await cfg.update(key, value, vscode.ConfigurationTarget.Global);
  return readExtensionSettings();
}

const UNREGISTERED_CONFIG_RE = /not a registered configuration/i;

export function formatSettingUpdateError(err: unknown): {
  message: string;
  action?: ModalErrorAction;
} {
  const message = err instanceof Error ? err.message : String(err);
  if (UNREGISTERED_CONFIG_RE.test(message)) {
    return {
      message:
        "Reload the VS Code window to register this setting after updating Agy Code.",
      action: "reloadWindow",
    };
  }
  return { message };
}

function extractHttpsUrl(raw: string): string | undefined {
  const match = raw.match(/https:\/\/[^\s)>'"]+/i);
  if (!match) {
    return undefined;
  }
  const cleaned = match[0].replace(/[.,;:]+$/, "");
  return /^https:\/\/.+/i.test(cleaned) ? cleaned : undefined;
}

const STATUS_LINE_RE =
  /^(?:daemon\s+)?(?:status|state|active|состояние)\s*[:=]\s*(.+)$/i;
const NEGATIVE_STATUS_RE =
  /\b(not running|stopped|inactive|disabled|dead|failed|ready|not installed|not registered|unregistered)\b|не запущен|остановлен|готово|отключено/i;
const POSITIVE_STATUS_RE =
  /\b(running|active|started|online|connected|live)\b|выполняется|работает|wird ausgeführt|en cours|en ejecución|正在运行|実行中/i;
const PID_VALUE_RE = /^\s*(?:daemon\s+)?pid\s*[:=]\s*([1-9]\d*)\b/im;
const REMOTE_MODE_RE = /^\s*mode\s*[:=]\s*remote-control(?:\s|$)/im;
const DAEMON_STARTED_RE = /\bremote-control daemon started\b/i;
const ACTIVE_COUNT_RE = /^\s*active count\s*=\s*[1-9]\d*\b/im;
const ZERO_ACTIVE_COUNT_RE = /^\s*active count\s*=\s*0\b/im;
const INSTANCE_NAME_RE = /^\s*instance name\s*[:=]\s*(.+)$/im;
const TRAILING_URL_HINT_RE = /\s*\((?:find it at\s+)?https?:\/\/[^)]+\)\s*$/i;
const RESTART_REFUSED_RE =
  /(?:active turns?|cannot restart|refus(?:ed|ing)|--force)/i;
const START_RETRY_DELAYS_MS = [700, 1200, 1800, 2500] as const;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function splitLines(trimmed: string): string[] {
  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function isPositiveStatus(text: string): boolean {
  return POSITIVE_STATUS_RE.test(text) && !NEGATIVE_STATUS_RE.test(text);
}

function resolveRemoteStatus(
  trimmed: string,
  lines: string[],
): { running: boolean; statusText: string } {
  const statusValues: string[] = [];
  for (const line of lines) {
    const value = line.match(STATUS_LINE_RE)?.[1]?.trim();
    if (value) {
      statusValues.push(value);
    }
  }

  const positive = statusValues.find(isPositiveStatus);
  if (positive) {
    return { running: true, statusText: positive };
  }

  const negative = statusValues.find((value) => NEGATIVE_STATUS_RE.test(value));
  if (negative) {
    return { running: false, statusText: negative };
  }

  if (PID_VALUE_RE.test(trimmed) || ACTIVE_COUNT_RE.test(trimmed)) {
    return { running: true, statusText: "running" };
  }

  const fallbackRunning =
    statusValues.length === 0 &&
    !ZERO_ACTIVE_COUNT_RE.test(trimmed) &&
    isPositiveStatus(trimmed);
  return {
    running: fallbackRunning,
    statusText: lines[0] || "Unknown",
  };
}

export function parseRemoteControlOutput(
  stdout: string,
  fallbackUrl?: string,
): RemoteControlStatus {
  const trimmed = stdout.trim();
  const lines = splitLines(trimmed);
  const { running, statusText } = resolveRemoteStatus(trimmed, lines);

  const rawName = trimmed.match(INSTANCE_NAME_RE)?.[1]?.trim();
  const cleanedName = rawName?.replace(TRAILING_URL_HINT_RE, "").trim();
  const instanceName =
    cleanedName && !/not assigned|none|n\/a/i.test(cleanedName)
      ? cleanedName
      : undefined;
  const dashboardUrl =
    extractHttpsUrl(stdout) ?? fallbackUrl ?? REMOTE_DASHBOARD_URL;

  const status: RemoteControlStatus = {
    running,
    statusText,
    dashboardUrl,
  };
  if (instanceName) {
    status.instanceName = instanceName;
  }
  if (trimmed) {
    status.rawOutput = trimmed;
  }
  return status;
}

export function parseServerRemoteStatus(stdout: string): {
  running: boolean;
  statusText?: string;
  rawOutput?: string;
} {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return { running: false };
  }
  const lines = splitLines(trimmed);
  if (
    resolveRemoteStatus(trimmed, lines).running &&
    REMOTE_MODE_RE.test(trimmed)
  ) {
    const pid = trimmed.match(PID_VALUE_RE)?.[1];
    return {
      running: true,
      statusText: pid ? `running (PID ${pid})` : "running",
      rawOutput: trimmed,
    };
  }
  return { running: false, rawOutput: trimmed };
}

export function mergeServerRemoteStatus(
  remote: RemoteControlStatus,
  serverStdout: string,
): RemoteControlStatus {
  if (remote.running) {
    return remote;
  }
  const server = parseServerRemoteStatus(serverStdout);
  if (!server.running) {
    return remote;
  }
  return {
    ...remote,
    running: true,
    statusText: server.statusText ?? "running",
    rawOutput: [remote.rawOutput, server.rawOutput].filter(Boolean).join("\n\n"),
  };
}

function formatRemoteError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  if (/unknown (command|subcommand).*remote-control/i.test(message)) {
    return new Error(
      "This version of agy CLI does not support remote-control. Run `agy update` to upgrade.",
    );
  }
  return err instanceof Error ? err : new Error(message);
}

async function runRemoteAgy(
  args: string[],
  output?: vscode.OutputChannel,
): Promise<string> {
  try {
    return await runAgy(["remote-control", ...args], output);
  } catch (err) {
    throw formatRemoteError(err);
  }
}

interface RemoteControlStatusCheck {
  status: RemoteControlStatus;
  serverRemoteRunning: boolean;
  checkedServerStatus: boolean;
}

async function readRemoteControlStatus(
  output?: vscode.OutputChannel,
  fallbackUrl?: string,
): Promise<RemoteControlStatusCheck> {
  const stdout = await runRemoteAgy(["status"], output);
  const parsed = parseRemoteControlOutput(stdout, fallbackUrl);
  if (parsed.running) {
    return {
      status: parsed,
      serverRemoteRunning: false,
      checkedServerStatus: false,
    };
  }
  try {
    const serverStdout = await runAgy(["server", "status"], output);
    const server = parseServerRemoteStatus(serverStdout);
    return {
      status: mergeServerRemoteStatus(parsed, serverStdout),
      serverRemoteRunning: server.running,
      checkedServerStatus: true,
    };
  } catch {
    return {
      status: parsed,
      serverRemoteRunning: false,
      checkedServerStatus: true,
    };
  }
}

export async function getRemoteControlStatus(
  output?: vscode.OutputChannel,
  fallbackUrl?: string,
): Promise<RemoteControlStatus> {
  return (await readRemoteControlStatus(output, fallbackUrl)).status;
}

export async function startRemoteControl(
  name?: string,
  sessionOnly?: boolean,
  output?: vscode.OutputChannel,
): Promise<RemoteControlStatus> {
  const args = ["start"];
  const trimmedName = name?.trim();
  if (trimmedName) {
    args.push("--name", trimmedName);
  }
  if (sessionOnly) {
    args.push("--session");
  }
  const stdout = await runRemoteAgy(args, output);
  const startStdout = stdout.trim();
  const startUrl = extractHttpsUrl(stdout);
  let status = await getRemoteControlStatus(output, startUrl);
  for (const delayMs of START_RETRY_DELAYS_MS) {
    if (status.running) {
      break;
    }
    await wait(delayMs);
    status = await getRemoteControlStatus(output, startUrl);
  }
  if (!status.running && startStdout) {
    if (!DAEMON_STARTED_RE.test(startStdout)) {
      throw new Error(startStdout);
    }
    return {
      ...status,
      rawOutput: [startStdout, status.rawOutput].filter(Boolean).join("\n\n"),
    };
  }
  return status;
}

export async function stopRemoteControl(
  output?: vscode.OutputChannel,
): Promise<RemoteControlStatus> {
  await runRemoteAgy(["stop"], output);
  let check = await readRemoteControlStatus(output);
  if (check.status.running) {
    let shouldStopServer = check.serverRemoteRunning;
    if (!check.checkedServerStatus) {
      try {
        const serverStdout = await runAgy(["server", "status"], output);
        shouldStopServer = parseServerRemoteStatus(serverStdout).running;
      } catch {
        shouldStopServer = false;
      }
    }
    if (shouldStopServer) {
      try {
        await runAgy(["server", "stop"], output);
      } catch {}
      check = await readRemoteControlStatus(output);
    }
  }
  return check.status;
}

export async function restartRemoteControl(
  output?: vscode.OutputChannel,
): Promise<RemoteControlStatus> {
  let serverStdout = "";
  try {
    serverStdout = await runAgy(["server", "status"], output);
  } catch {
    serverStdout = "";
  }

  const server = parseServerRemoteStatus(serverStdout);
  const readCurrentStatus = async (
    fallbackUrl?: string,
  ): Promise<RemoteControlStatus> => {
    try {
      return await getRemoteControlStatus(output, fallbackUrl);
    } catch {
      return {
        running: server.running,
        statusText: server.statusText ?? "not running",
        dashboardUrl: fallbackUrl ?? REMOTE_DASHBOARD_URL,
        ...(server.rawOutput ? { rawOutput: server.rawOutput } : {}),
      };
    }
  };

  if (!server.running) {
    const status = await readCurrentStatus();
    return {
      ...status,
      error: "Remote Control server is not running in remote-control mode.",
    };
  }

  let restartStdout = "";
  try {
    restartStdout = (await runAgy(["server", "restart"], output)).trim();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = await readCurrentStatus();
    return {
      ...status,
      error: message,
    };
  }

  if (restartStdout && RESTART_REFUSED_RE.test(restartStdout)) {
    const status = await readCurrentStatus();
    return {
      ...status,
      error: restartStdout,
    };
  }

  const restartUrl = extractHttpsUrl(restartStdout);
  let status = await getRemoteControlStatus(output, restartUrl);
  for (const delayMs of START_RETRY_DELAYS_MS) {
    if (status.running) {
      break;
    }
    await wait(delayMs);
    status = await getRemoteControlStatus(output, restartUrl);
  }
  if (!status.running) {
    return {
      ...status,
      ...(restartStdout
        ? {
            rawOutput: [restartStdout, status.rawOutput]
              .filter(Boolean)
              .join("\n\n"),
          }
        : {}),
      error: "Remote Control server did not come back up after restart.",
    };
  }
  return status;
}

export function resolveBrainDir(
  sessionId: string,
  brainRoot: string = DEFAULT_BRAIN_ROOT,
): string | null {
  if (
    !sessionId ||
    sessionId === "." ||
    sessionId.includes("..") ||
    sessionId.startsWith("pending-") ||
    !SAFE_SESSION_ID_RE.test(sessionId)
  ) {
    return null;
  }
  return join(brainRoot, sessionId);
}

async function readHeadText(filePath: string): Promise<string> {
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(ARTIFACT_HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, ARTIFACT_HEAD_BYTES, 0);
    return new StringDecoder("utf8").write(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function extractMarkdownTitle(head: string, fileName: string): string {
  const lines = head.replace(/^\uFEFF/, "").split(/\r?\n/);
  let start = 0;
  if (lines.length > 0 && /^---\s*$/.test(lines[0])) {
    let closed = -1;
    for (let i = 1; i < lines.length; i += 1) {
      if (/^(?:---|\.\.\.)\s*$/.test(lines[i])) {
        closed = i;
        break;
      }
    }
    if (closed === -1) {
      return fileName.replace(/\.md$/i, "");
    }
    start = closed + 1;
  }

  let fenceChar = "";
  let fenceLen = 0;
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i];
    if (fenceChar) {
      const closeMatch = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (
        closeMatch &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }

    const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (openMatch) {
      fenceChar = openMatch[1][0];
      fenceLen = openMatch[1].length;
      continue;
    }

    const match = line.match(/^#\s+(.+)$/);
    if (match) {
      const heading = match[1].replace(/\s+#+\s*$/, "").trim();
      if (heading) {
        return heading;
      }
    }
  }
  return fileName.replace(/\.md$/i, "");
}

async function readArtifactSummary(filePath: string): Promise<string | undefined> {
  try {
    const raw = await readFile(`${filePath}.metadata.json`, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || typeof parsed.summary !== "string") {
      return undefined;
    }
    const firstLine = parsed.summary
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (!firstLine) {
      return undefined;
    }
    return firstLine.length > ARTIFACT_SUMMARY_MAX
      ? `${firstLine.slice(0, ARTIFACT_SUMMARY_MAX - 1).trimEnd()}…`
      : firstLine;
  } catch {
    return undefined;
  }
}

export async function listSessionArtifacts(
  sessionId: string,
  brainRoot: string = DEFAULT_BRAIN_ROOT,
): Promise<{ sessionId: string; dir: string; items: ArtifactEntry[] }> {
  const dir = resolveBrainDir(sessionId, brainRoot);
  if (!dir) {
    return { sessionId, dir: "", items: [] };
  }

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err ? err.code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { sessionId, dir, items: [] };
    }
    throw err;
  }

  const mdNames = entries
    .filter(
      (entry) =>
        entry.isFile() &&
        !entry.name.startsWith(".") &&
        /\.md$/i.test(entry.name) &&
        !RESOLVED_ARTIFACT_RE.test(entry.name),
    )
    .map((entry) => entry.name);

  const items: ArtifactEntry[] = [];
  await Promise.all(
    mdNames.map(async (name) => {
      const filePath = join(dir, name);
      let info;
      try {
        info = await stat(filePath);
      } catch (err) {
        const code =
          err && typeof err === "object" && "code" in err
            ? String(err.code)
            : "";
        if (SKIPPABLE_STAT_CODES.has(code)) {
          return;
        }
        throw err;
      }
      if (!info.isFile()) {
        return;
      }

      let head = "";
      try {
        head = await readHeadText(filePath);
      } catch (err) {
        const code =
          err && typeof err === "object" && "code" in err
            ? String(err.code)
            : "";
        if (code === "ENOENT") {
          return;
        }
        if (!SKIPPABLE_READ_CODES.has(code)) {
          throw err;
        }
      }

      const summary = await readArtifactSummary(filePath);
      const entry: ArtifactEntry = {
        name,
        title: extractMarkdownTitle(head, name),
        path: filePath,
        size: info.size,
        mtimeMs: info.mtimeMs,
      };
      if (summary) {
        entry.summary = summary;
      }
      items.push(entry);
    }),
  );

  items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  return { sessionId, dir, items };
}
