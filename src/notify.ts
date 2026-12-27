import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export const MAX_NOTIFY_TITLE_LENGTH = 100;
export const MAX_NOTIFY_BODY_LENGTH = 220;

export const WINDOWS_FALLBACK_AUMID =
  "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

const MACOS_NOTIFY_TIMEOUT_MS = 5_000;
const WINDOWS_NOTIFY_TIMEOUT_MS = 15_000;
const CONTROL_AND_WS_RE = /[\u0000-\u001f\u007f\s]+/g;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

const WINDOWS_TOAST_SCRIPT = [
  "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
  "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
  "$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
  "$nodes = $xml.GetElementsByTagName('text')",
  "$nodes.Item(0).AppendChild($xml.CreateTextNode([string]$env:AGY_NOTIFY_TITLE)) | Out-Null",
  "$nodes.Item(1).AppendChild($xml.CreateTextNode([string]$env:AGY_NOTIFY_BODY)) | Out-Null",
  "if ($env:AGY_NOTIFY_LAUNCH) { $xml.DocumentElement.SetAttribute('activationType', 'protocol'); $xml.DocumentElement.SetAttribute('launch', [string]$env:AGY_NOTIFY_LAUNCH) }",
  "$audio = $xml.CreateElement('audio')",
  "$audio.SetAttribute('silent', 'true')",
  "$xml.DocumentElement.AppendChild($audio) | Out-Null",
  "$toast = New-Object Windows.UI.Notifications.ToastNotification $xml",
  `$fallbackAumid = '${WINDOWS_FALLBACK_AUMID}'`,
  "$aumid = $fallbackAumid",
  "if ($env:AGY_NOTIFY_AUMID) { $candidate = [string]$env:AGY_NOTIFY_AUMID; $registered = $false; try { $registered = (Test-Path -LiteralPath ('HKCU:\\Software\\Classes\\AppUserModelId\\' + $candidate)) -or (Test-Path -LiteralPath ('HKLM:\\Software\\Classes\\AppUserModelId\\' + $candidate)) } catch {}; if (-not $registered) { try { $registered = [bool](Get-StartApps | Where-Object { $_.AppID -eq $candidate } | Select-Object -First 1) } catch {} }; if ($registered) { $aumid = $candidate } }",
  "try { [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid).Show($toast) } catch { if ($aumid -ne $fallbackAumid) { [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($fallbackAumid).Show($toast) } }",
].join("; ");

export interface NotifyCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface NotifyOptions {
  /** Deep-link URI opened when the notification is clicked. */
  launchUri?: string;
  /** Windows AppUserModelId (e.g. from VS Code product.json win32AppUserModelId). */
  appUserModelId?: string;
  /** macOS bundle identifier (e.g. from VS Code product.json darwinBundleIdentifier). */
  darwinBundleId?: string;
  /**
   * Optional override for the `terminal-notifier` executable on macOS.
   * Pass a path to force `terminal-notifier`, `null` to force `osascript`,
   * or omit to auto-detect on `PATH` (cached once) in `sendNativeNotification`.
   */
  terminalNotifierPath?: string | null;
}

export interface EditorNotificationMeta {
  win32AppUserModelId?: string;
  darwinBundleId?: string;
}

const editorMetaCache = new Map<string, EditorNotificationMeta>();
let cachedTerminalNotifierPath: string | null | undefined;

function sanitizeText(text: string, maxLength: number): string {
  const cleaned = text.replace(CONTROL_AND_WS_RE, " ").trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
}

function sanitizeSingleLine(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const cleaned = value.replace(CONTROL_CHARS_RE, "").trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

function isExecutableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function buildNotificationUri(
  uriScheme: string,
  extensionId: string,
  sessionId?: string,
): string {
  const scheme = uriScheme.trim();
  const extId = extensionId.trim();
  const base = `${scheme}://${extId}/focus`;
  const trimmedSession = sessionId?.trim();
  if (!trimmedSession) {
    return base;
  }
  return `${base}?session=${encodeURIComponent(trimmedSession)}`;
}

export function readEditorNotificationMeta(
  appRoot?: string,
): EditorNotificationMeta {
  const root = appRoot?.trim();
  if (!root) {
    return {};
  }

  const cached = editorMetaCache.get(root);
  if (cached) {
    return { ...cached };
  }

  let meta: EditorNotificationMeta = {};
  try {
    const raw = fs.readFileSync(path.join(root, "product.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const win32AppUserModelId = sanitizeSingleLine(
        record.win32AppUserModelId,
      );
      const darwinBundleId =
        sanitizeSingleLine(record.darwinBundleIdentifier) ??
        sanitizeSingleLine(record.darwinBundleId);

      if (win32AppUserModelId) {
        meta.win32AppUserModelId = win32AppUserModelId;
      }
      if (darwinBundleId) {
        meta.darwinBundleId = darwinBundleId;
      }
    }
  } catch {
    meta = {};
  }

  editorMetaCache.set(root, meta);
  return { ...meta };
}

export function findTerminalNotifier(
  env: NodeJS.ProcessEnv = process.env,
  checkExecutable: (filePath: string) => boolean = isExecutableFile,
): string | null {
  const pathValue = env.PATH ?? env.Path ?? "";
  if (!pathValue) {
    return null;
  }

  for (const rawDir of pathValue.split(path.delimiter)) {
    const dir = rawDir.trim();
    if (!dir) {
      continue;
    }
    const candidate = path.join(dir, "terminal-notifier");
    if (checkExecutable(candidate)) {
      return candidate;
    }
  }

  return null;
}

function resolveCachedTerminalNotifier(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (cachedTerminalNotifierPath !== undefined) {
    return cachedTerminalNotifierPath;
  }
  cachedTerminalNotifierPath = findTerminalNotifier(env);
  return cachedTerminalNotifierPath;
}

export function clearNotificationCaches(): void {
  editorMetaCache.clear();
  cachedTerminalNotifierPath = undefined;
}

export function buildNotifyCommand(
  title: string,
  body: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  options: NotifyOptions = {},
): NotifyCommand | null {
  const safeTitle = sanitizeText(title, MAX_NOTIFY_TITLE_LENGTH);
  const safeBody = sanitizeText(body, MAX_NOTIFY_BODY_LENGTH);
  const safeLaunchUri = sanitizeSingleLine(options.launchUri);
  const safeAumid = sanitizeSingleLine(options.appUserModelId);
  const safeDarwinBundleId = sanitizeSingleLine(options.darwinBundleId);
  const safeTerminalNotifierPath =
    typeof options.terminalNotifierPath === "string"
      ? sanitizeSingleLine(options.terminalNotifierPath)
      : undefined;

  if (platform === "darwin") {
    if (safeTerminalNotifierPath) {
      const args = ["-title", safeTitle, "-message", safeBody];
      if (safeLaunchUri) {
        args.push("-open", safeLaunchUri);
      } else if (safeDarwinBundleId) {
        args.push("-activate", safeDarwinBundleId);
      }
      return {
        command: safeTerminalNotifierPath,
        args,
        env: { ...env },
      };
    }

    return {
      command: "osascript",
      args: [
        "-e",
        "on run argv",
        "-e",
        "display notification (item 2 of argv) with title (item 1 of argv)",
        "-e",
        "end run",
        "--",
        safeTitle,
        safeBody,
      ],
      env: { ...env },
    };
  }

  if (platform === "win32") {
    const nextEnv: NodeJS.ProcessEnv = {
      ...env,
      AGY_NOTIFY_TITLE: safeTitle,
      AGY_NOTIFY_BODY: safeBody,
    };
    if (safeLaunchUri) {
      nextEnv.AGY_NOTIFY_LAUNCH = safeLaunchUri;
    } else {
      delete nextEnv.AGY_NOTIFY_LAUNCH;
    }
    if (safeAumid) {
      nextEnv.AGY_NOTIFY_AUMID = safeAumid;
    } else {
      delete nextEnv.AGY_NOTIFY_AUMID;
    }

    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_TOAST_SCRIPT],
      env: nextEnv,
    };
  }

  return null;
}

export function sendNativeNotification(
  title: string,
  body: string,
  options: NotifyOptions = {},
): void {
  const platform = process.platform;
  const resolvedOptions: NotifyOptions =
    platform === "darwin" && options.terminalNotifierPath === undefined
      ? {
          ...options,
          terminalNotifierPath: resolveCachedTerminalNotifier(process.env),
        }
      : options;

  const spec = buildNotifyCommand(
    title,
    body,
    platform,
    process.env,
    resolvedOptions,
  );
  if (!spec) {
    return;
  }

  const timeoutMs =
    platform === "win32" ? WINDOWS_NOTIFY_TIMEOUT_MS : MACOS_NOTIFY_TIMEOUT_MS;

  try {
    const child = spawn(spec.command, spec.args, {
      env: spec.env,
      windowsHide: true,
      stdio: "ignore",
    });

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
    }, timeoutMs);
    timer.unref?.();

    const clear = (): void => {
      clearTimeout(timer);
    };
    child.on("error", clear);
    child.on("exit", clear);
    child.on("close", clear);
  } catch {}
}
