import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

import {
  MAX_NOTIFY_BODY_LENGTH,
  MAX_NOTIFY_TITLE_LENGTH,
  buildNotifyCommand,
  sendNativeNotification,
} from "../notify";

describe("buildNotifyCommand", () => {
  it("builds a silent osascript command passing UTF-8 title and body via positional argv on darwin", () => {
    const spec = buildNotifyCommand(
      "Agy Code — Готово ✅",
      "Сборка завершена — 0 ошибок",
      "darwin",
      { PATH: "/usr/bin" },
    );

    expect(spec).not.toBeNull();
    expect(spec!.command).toBe("osascript");
    expect(spec!.args).toEqual([
      "-e",
      "on run argv",
      "-e",
      "display notification (item 2 of argv) with title (item 1 of argv)",
      "-e",
      "end run",
      "--",
      "Agy Code — Готово ✅",
      "Сборка завершена — 0 ошибок",
    ]);
    expect(spec!.args.slice(0, 6).join(" ")).not.toMatch(/sound\s+name/i);
    expect(spec!.env).toEqual({ PATH: "/usr/bin" });
    expect(spec!.env.AGY_NOTIFY_TITLE).toBeUndefined();
    expect(spec!.env.AGY_NOTIFY_BODY).toBeUndefined();
  });

  it("safely separates leading dashes after -- on darwin", () => {
    const spec = buildNotifyCommand("-e exploit", "--flag body", "darwin", {});

    expect(spec).not.toBeNull();
    const sepIndex = spec!.args.indexOf("--");
    expect(sepIndex).toBeGreaterThan(0);
    expect(spec!.args.slice(sepIndex + 1)).toEqual([
      "-e exploit",
      "--flag body",
    ]);
  });

  it("builds a silent WinRT Toast PowerShell command reading string-cast env vars on win32", () => {
    const spec = buildNotifyCommand(
      "Agy Code — Approval needed",
      "Run npm test",
      "win32",
      { PATH: "C:\\Windows\\System32" },
    );

    expect(spec).not.toBeNull();
    expect(spec!.command).toBe("powershell.exe");
    expect(spec!.args.slice(0, 3)).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-Command",
    ]);
    const script = spec!.args[3];
    expect(script).toContain("ToastNotificationManager");
    expect(script).toContain("ToastText02");
    expect(script).toContain(
      "$xml.CreateTextNode([string]$env:AGY_NOTIFY_TITLE)",
    );
    expect(script).toContain(
      "$xml.CreateTextNode([string]$env:AGY_NOTIFY_BODY)",
    );
    expect(script).toContain("CreateElement('audio')");
    expect(script).toContain("SetAttribute('silent', 'true')");
    expect(script).toContain("$xml.DocumentElement.AppendChild($audio)");
    expect(script).toContain(
      "CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($toast)",
    );
    expect(spec!.env.PATH).toBe("C:\\Windows\\System32");
    expect(spec!.env.AGY_NOTIFY_TITLE).toBe("Agy Code — Approval needed");
    expect(spec!.env.AGY_NOTIFY_BODY).toBe("Run npm test");
  });

  it("returns null on unsupported platforms", () => {
    expect(buildNotifyCommand("Title", "Body", "linux", {})).toBeNull();
    expect(buildNotifyCommand("Title", "Body", "freebsd", {})).toBeNull();
  });

  it("sanitizes newlines, control characters, and clamps long title and body", () => {
    const rawTitle = `  Agy\tCode\r\n\u0000\u001b${"X".repeat(150)}  `;
    const rawBody = `\nLine 1\r\n\u0007Line 2\t${"Y".repeat(300)}\n`;

    const darwin = buildNotifyCommand(rawTitle, rawBody, "darwin", {});
    expect(darwin).not.toBeNull();
    const darwinTitle = darwin!.args[darwin!.args.length - 2];
    const darwinBody = darwin!.args[darwin!.args.length - 1];
    expect(darwinTitle.length).toBeLessThanOrEqual(MAX_NOTIFY_TITLE_LENGTH);
    expect(darwinTitle.endsWith("…")).toBe(true);
    expect(darwinTitle.startsWith("Agy Code ")).toBe(true);
    expect(darwinTitle).not.toMatch(/[\u0000-\u001f\u007f]/);

    expect(darwinBody.length).toBeLessThanOrEqual(MAX_NOTIFY_BODY_LENGTH);
    expect(darwinBody.endsWith("…")).toBe(true);
    expect(darwinBody.startsWith("Line 1 Line 2 ")).toBe(true);
    expect(darwinBody).not.toMatch(/[\u0000-\u001f\u007f]/);

    const win = buildNotifyCommand(rawTitle, rawBody, "win32", {});
    expect(win).not.toBeNull();
    expect(win!.env.AGY_NOTIFY_TITLE).toBe(darwinTitle);
    expect(win!.env.AGY_NOTIFY_BODY).toBe(darwinBody);
  });

  it("never interpolates untrusted text into script code", () => {
    const payload = `"; do shell script "rm -rf /"; <text>$(calc)</text> '`;

    const darwin = buildNotifyCommand(payload, payload, "darwin", {});
    expect(darwin).not.toBeNull();
    const scriptPart = darwin!.args.slice(0, darwin!.args.indexOf("--")).join(" ");
    expect(scriptPart).not.toContain("rm -rf");
    expect(scriptPart).not.toContain("$(calc)");
    expect(darwin!.args.slice(darwin!.args.indexOf("--") + 1)).toEqual([
      payload,
      payload,
    ]);

    const win = buildNotifyCommand(payload, payload, "win32", {});
    expect(win).not.toBeNull();
    expect(win!.args.join(" ")).not.toContain("rm -rf");
    expect(win!.args.join(" ")).not.toContain("$(calc)");
    expect(win!.env.AGY_NOTIFY_TITLE).toBe(payload);
    expect(win!.env.AGY_NOTIFY_BODY).toBe(payload);
  });
});

describe("sendNativeNotification", () => {
  afterEach(() => {
    spawnMock.mockReset();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("spawns fire-and-forget process with windowsHide and stdio ignore and clears timeout on exit", () => {
    vi.useFakeTimers();
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");

    const child = Object.assign(new EventEmitter(), {
      kill: vi.fn(),
    });
    spawnMock.mockReturnValue(child);

    sendNativeNotification("Agy Code — Done", "Task finished");

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [command, args, opts] = spawnMock.mock.calls[0];
    expect(command).toBe("osascript");
    expect(args.slice(-3)).toEqual(["--", "Agy Code — Done", "Task finished"]);
    expect(opts.windowsHide).toBe(true);
    expect(opts.stdio).toBe("ignore");

    child.emit("exit", 0, null);
    vi.advanceTimersByTime(10_000);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("uses a 5s timeout on darwin and a 15s timeout on win32, and swallows spawn errors", () => {
    vi.useFakeTimers();

    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const macChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock.mockReturnValueOnce(macChild);
    sendNativeNotification("Agy Code — Error", "Mac timeout");
    vi.advanceTimersByTime(4_999);
    expect(macChild.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(macChild.kill).toHaveBeenCalledTimes(1);

    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const winChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock.mockReturnValueOnce(winChild);
    sendNativeNotification("Agy Code — Error", "Win timeout");
    vi.advanceTimersByTime(5_000);
    expect(winChild.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(9_999);
    expect(winChild.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(winChild.kill).toHaveBeenCalledTimes(1);

    spawnMock.mockImplementationOnce(() => {
      throw new Error("ENOENT");
    });
    expect(() =>
      sendNativeNotification("Agy Code — Error", "Spawn throws"),
    ).not.toThrow();

    const errChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock.mockReturnValueOnce(errChild);
    sendNativeNotification("Agy Code — Error", "Async error");
    expect(() => errChild.emit("error", new Error("ENOENT"))).not.toThrow();
  });

  it("does not spawn anything on unsupported platforms", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    sendNativeNotification("Agy Code — Done", "Linux no-op");
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
