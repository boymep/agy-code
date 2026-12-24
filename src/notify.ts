import { spawn } from "node:child_process";

export const MAX_NOTIFY_TITLE_LENGTH = 100;
export const MAX_NOTIFY_BODY_LENGTH = 220;

const MACOS_NOTIFY_TIMEOUT_MS = 5_000;
const WINDOWS_NOTIFY_TIMEOUT_MS = 15_000;
const CONTROL_AND_WS_RE = /[\u0000-\u001f\u007f\s]+/g;

const WINDOWS_TOAST_SCRIPT = [
  "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
  "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
  "$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
  "$nodes = $xml.GetElementsByTagName('text')",
  "$nodes.Item(0).AppendChild($xml.CreateTextNode([string]$env:AGY_NOTIFY_TITLE)) | Out-Null",
  "$nodes.Item(1).AppendChild($xml.CreateTextNode([string]$env:AGY_NOTIFY_BODY)) | Out-Null",
  "$audio = $xml.CreateElement('audio')",
  "$audio.SetAttribute('silent', 'true')",
  "$xml.DocumentElement.AppendChild($audio) | Out-Null",
  "$toast = New-Object Windows.UI.Notifications.ToastNotification $xml",
  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($toast)",
].join("; ");

export interface NotifyCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

function sanitizeText(text: string, maxLength: number): string {
  const cleaned = text.replace(CONTROL_AND_WS_RE, " ").trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
}

export function buildNotifyCommand(
  title: string,
  body: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): NotifyCommand | null {
  const safeTitle = sanitizeText(title, MAX_NOTIFY_TITLE_LENGTH);
  const safeBody = sanitizeText(body, MAX_NOTIFY_BODY_LENGTH);

  if (platform === "darwin") {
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
    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_TOAST_SCRIPT],
      env: {
        ...env,
        AGY_NOTIFY_TITLE: safeTitle,
        AGY_NOTIFY_BODY: safeBody,
      },
    };
  }

  return null;
}

export function sendNativeNotification(title: string, body: string): void {
  const platform = process.platform;
  const spec = buildNotifyCommand(title, body, platform);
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
