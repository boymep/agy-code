import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MAX_CLIPBOARD_PNG_BYTES = 15 * 1024 * 1024;
const CLIPBOARD_TIMEOUT_MS = 10_000;
const PNG_DATA_URL_RE = /^data:image\/png;base64,([\s\S]*)$/i;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export interface ClipboardCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  useStdin?: boolean;
}

export function buildImageClipboardCommand(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): ClipboardCommand {
  if (platform === "win32") {
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-Command",
        "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $img = [System.Drawing.Image]::FromFile($env:AGY_CLIP_PATH); try { [System.Windows.Forms.Clipboard]::SetImage($img) } finally { $img.Dispose() }",
      ],
      env: { ...env, AGY_CLIP_PATH: filePath },
    };
  }

  if (platform === "darwin") {
    return {
      command: "osascript",
      args: [
        "-e",
        'set the clipboard to (read (POSIX file (system attribute "AGY_CLIP_PATH")) as «class PNGf»)',
      ],
      env: { ...env, AGY_CLIP_PATH: filePath },
    };
  }

  if (env.WAYLAND_DISPLAY) {
    return {
      command: "wl-copy",
      args: ["--type", "image/png"],
      env: { ...env },
      useStdin: true,
    };
  }

  return {
    command: "xclip",
    args: ["-selection", "clipboard", "-t", "image/png", "-i", filePath],
    env: { ...env },
  };
}

export function decodePngDataUrl(dataUrl: string): Buffer | null {
  const match = PNG_DATA_URL_RE.exec(dataUrl.trim());
  if (!match) {
    return null;
  }
  const b64 = match[1].replace(/\s+/g, "");
  if (!b64 || b64.length % 4 === 1 || !BASE64_RE.test(b64)) {
    return null;
  }
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const estimated = Math.floor((b64.length * 3) / 4) - padding;
  if (estimated <= 0 || estimated > MAX_CLIPBOARD_PNG_BYTES) {
    return null;
  }
  const buf = Buffer.from(b64, "base64");
  if (buf.length === 0 || buf.length > MAX_CLIPBOARD_PNG_BYTES) {
    return null;
  }
  return buf;
}

function runClipboardCommand(
  spec: ClipboardCommand,
  stdinData: Buffer | undefined,
  platform: NodeJS.Platform,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderr = "";

    const child = spawn(spec.command, spec.args, {
      env: spec.env,
      windowsHide: true,
      stdio: [spec.useStdin ? "pipe" : "ignore", "ignore", "pipe"],
    });

    const finish = (err?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    };

    const timer = setTimeout(() => {
      child.kill();
      finish(new Error("Clipboard command timed out"));
    }, CLIPBOARD_TIMEOUT_MS);

    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (
        err.code === "ENOENT" &&
        platform !== "win32" &&
        platform !== "darwin"
      ) {
        finish(
          new Error("Install wl-clipboard or xclip to copy images on Linux"),
        );
        return;
      }
      finish(err);
    });

    child.on("exit", (code, signal) => {
      if (code === 0) {
        child.stderr?.destroy();
        finish();
        return;
      }
      if (signal) {
        finish(new Error(`Clipboard command terminated by ${signal}`));
      }
    });

    child.on("close", (code) => {
      if (code === 0) {
        finish();
        return;
      }
      const detail = stderr.trim();
      finish(
        new Error(
          detail || `Clipboard command exited with code ${code ?? "unknown"}`,
        ),
      );
    });

    if (spec.useStdin && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(stdinData);
    }
  });
}

export async function copyPngToClipboard(pngBuffer: Buffer): Promise<void> {
  const filePath = join(tmpdir(), `agy-clip-${randomUUID()}.png`);
  await writeFile(filePath, pngBuffer);
  try {
    const spec = buildImageClipboardCommand(filePath);
    await runClipboardCommand(
      spec,
      spec.useStdin ? pngBuffer : undefined,
      process.platform,
    );
  } finally {
    await unlink(filePath).catch(() => undefined);
  }
}
