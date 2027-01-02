import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

import {
  MAX_NOTIFY_BODY_LENGTH,
  MAX_NOTIFY_TITLE_LENGTH,
  WINDOWS_FALLBACK_AUMID,
  buildNotificationUri,
  buildNotifyCommand,
  clearNotificationCaches,
  findBundledMacOSNotifierApp,
  findTerminalNotifier,
  readEditorNotificationMeta,
  sendNativeNotification,
} from "../notify";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-notify-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearNotificationCaches();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("buildNotificationUri", () => {
  it("builds a focus URI without session query when sessionId is omitted or blank", () => {
    expect(buildNotificationUri("vscode", "boymep.agy-code")).toBe(
      "vscode://boymep.agy-code/focus",
    );
    expect(buildNotificationUri("vscode", "boymep.agy-code", undefined)).toBe(
      "vscode://boymep.agy-code/focus",
    );
    expect(buildNotificationUri("vscode", "boymep.agy-code", "")).toBe(
      "vscode://boymep.agy-code/focus",
    );
    expect(buildNotificationUri("vscode", "boymep.agy-code", "   ")).toBe(
      "vscode://boymep.agy-code/focus",
    );
  });

  it("appends URL-encoded session query parameter and supports custom URI schemes", () => {
    expect(buildNotificationUri("vscode", "boymep.agy-code", "sess-42")).toBe(
      "vscode://boymep.agy-code/focus?session=sess-42",
    );
    expect(
      buildNotificationUri(
        "vscode-insiders",
        "boymep.agy-code",
        "a/b?c=1&d=2 #3",
      ),
    ).toBe(
      "vscode-insiders://boymep.agy-code/focus?session=a%2Fb%3Fc%3D1%26d%3D2%20%233",
    );
    expect(buildNotificationUri(" cursor ", " boymep.agy-code ", "сессия 1")).toBe(
      "cursor://boymep.agy-code/focus?session=%D1%81%D0%B5%D1%81%D1%81%D0%B8%D1%8F%201",
    );
  });
});

describe("readEditorNotificationMeta", () => {
  it("returns an empty object when appRoot is missing or empty", () => {
    expect(readEditorNotificationMeta()).toEqual({});
    expect(readEditorNotificationMeta("")).toEqual({});
    expect(readEditorNotificationMeta("   ")).toEqual({});
  });

  it("reads win32AppUserModelId and darwinBundleIdentifier from product.json and caches per appRoot", () => {
    const dir = makeTempDir();
    const productPath = path.join(dir, "product.json");
    fs.writeFileSync(
      productPath,
      JSON.stringify({
        win32AppUserModelId: "Microsoft.VisualStudioCode",
        darwinBundleIdentifier: "com.microsoft.VSCode",
      }),
      "utf8",
    );

    const first = readEditorNotificationMeta(dir);
    expect(first).toEqual({
      win32AppUserModelId: "Microsoft.VisualStudioCode",
      darwinBundleId: "com.microsoft.VSCode",
    });

    // Mutating returned object does not mutate cache, and cache avoids re-reading disk.
    first.win32AppUserModelId = "Mutated";
    fs.rmSync(productPath);
    const second = readEditorNotificationMeta(dir);
    expect(second).toEqual({
      win32AppUserModelId: "Microsoft.VisualStudioCode",
      darwinBundleId: "com.microsoft.VSCode",
    });

    clearNotificationCaches();
    expect(readEditorNotificationMeta(dir)).toEqual({});
  });

  it("returns an empty object safely on missing files, malformed JSON, or non-string fields", () => {
    const missingDir = path.join(makeTempDir(), "does-not-exist");
    expect(readEditorNotificationMeta(missingDir)).toEqual({});

    const badJsonDir = makeTempDir();
    fs.writeFileSync(path.join(badJsonDir, "product.json"), "{not-json", "utf8");
    expect(readEditorNotificationMeta(badJsonDir)).toEqual({});

    const nonObjectDir = makeTempDir();
    fs.writeFileSync(path.join(nonObjectDir, "product.json"), "[]", "utf8");
    expect(readEditorNotificationMeta(nonObjectDir)).toEqual({});

    const emptyFieldsDir = makeTempDir();
    fs.writeFileSync(
      path.join(emptyFieldsDir, "product.json"),
      JSON.stringify({
        win32AppUserModelId: "   ",
        darwinBundleIdentifier: 123,
      }),
      "utf8",
    );
    expect(readEditorNotificationMeta(emptyFieldsDir)).toEqual({});
  });
});

describe("findBundledMacOSNotifierApp", () => {
  it("finds the bundled AgyCodeNotifier.app in the repository root", () => {
    const expectedApp = path.resolve(
      __dirname,
      "..",
      "..",
      "vendor",
      "mac.noindex",
      "AgyCodeNotifier.app",
    );
    expect(findBundledMacOSNotifierApp()).toBe(expectedApp);
  });

  it("returns null for an empty directory", () => {
    expect(findBundledMacOSNotifierApp(makeTempDir())).toBeNull();
  });

  it("self-heals missing executable bit (0o644 -> 0o755) on the bundled binary", () => {
    const root = makeTempDir();
    const appPath = path.join(
      root,
      "vendor",
      "mac.noindex",
      "AgyCodeNotifier.app",
    );
    const execPath = path.join(appPath, "Contents", "MacOS", "AgyCodeNotifier");
    fs.mkdirSync(path.dirname(execPath), { recursive: true });
    fs.writeFileSync(execPath, "#!/bin/sh\n", "utf8");
    fs.chmodSync(execPath, 0o644);

    expect(findBundledMacOSNotifierApp(root)).toBe(appPath);
    if (process.platform !== "win32") {
      const mode = fs.statSync(execPath).mode & 0o111;
      expect(mode).not.toBe(0);
    }
  });

  it("supports an injectable executable check", () => {
    const root = "/fake/ext";
    const expectedApp = path.join(
      root,
      "vendor",
      "mac.noindex",
      "AgyCodeNotifier.app",
    );
    const expectedExec = path.join(
      expectedApp,
      "Contents",
      "MacOS",
      "AgyCodeNotifier",
    );
    expect(
      findBundledMacOSNotifierApp(root, (p) => p === expectedExec),
    ).toBe(expectedApp);
    expect(findBundledMacOSNotifierApp(root, () => false)).toBeNull();
  });
});

describe("findTerminalNotifier", () => {
  it("returns null when PATH is empty or binary is absent", () => {
    expect(findTerminalNotifier({})).toBeNull();
    expect(findTerminalNotifier({ PATH: "" })).toBeNull();
    expect(
      findTerminalNotifier({ PATH: makeTempDir() }),
    ).toBeNull();
  });

  it("locates an executable terminal-notifier on PATH and skips directories", () => {
    const dirWithSubdir = makeTempDir();
    fs.mkdirSync(path.join(dirWithSubdir, "terminal-notifier"));

    const binDir = makeTempDir();
    const binPath = path.join(binDir, "terminal-notifier");
    fs.writeFileSync(binPath, "#!/bin/sh\n", "utf8");
    try {
      fs.chmodSync(binPath, 0o755);
    } catch {}

    const found = findTerminalNotifier({
      PATH: [dirWithSubdir, binDir].join(path.delimiter),
    });
    expect(found).toBe(binPath);
  });

  it("supports an injectable executable check for unit testing", () => {
    const envPath = ["/usr/bin", "/opt/homebrew/bin"].join(path.delimiter);
    const expected = path.join("/opt/homebrew/bin", "terminal-notifier");
    const found = findTerminalNotifier(
      { PATH: envPath },
      (candidate) => candidate === expected,
    );
    expect(found).toBe(expected);
  });
});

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

  it("uses /usr/bin/open -g -n -a with bundled macOS notifier app and passes both -open and -activate", () => {
    const appPath = "/ext/vendor/mac.noindex/AgyCodeNotifier.app";
    const spec = buildNotifyCommand(
      "Agy Code — Done",
      "Build finished",
      "darwin",
      { PATH: "/usr/bin" },
      {
        macOSNotifierAppPath: appPath,
        terminalNotifierPath: "/opt/homebrew/bin/terminal-notifier",
        launchUri: "vscode://boymep.agy-code/focus?session=abc",
        darwinBundleId: "com.microsoft.VSCode",
      },
    );

    expect(spec).not.toBeNull();
    expect(spec!.command).toBe("/usr/bin/open");
    expect(spec!.args).toEqual([
      "-g",
      "-n",
      "-a",
      appPath,
      "--args",
      "-title",
      "Agy Code — Done",
      "-message",
      "Build finished",
      "-open",
      "vscode://boymep.agy-code/focus?session=abc",
      "-activate",
      "com.microsoft.VSCode",
    ]);
    expect(spec!.env).toEqual({ PATH: "/usr/bin" });
  });

  it("falls back to terminal-notifier or osascript on darwin when macOSNotifierAppPath is null", () => {
    const withTerminalNotifier = buildNotifyCommand(
      "Agy Code — Done",
      "Build finished",
      "darwin",
      {},
      {
        macOSNotifierAppPath: null,
        terminalNotifierPath: "/opt/homebrew/bin/terminal-notifier",
        launchUri: "vscode://boymep.agy-code/focus",
      },
    );
    expect(withTerminalNotifier).not.toBeNull();
    expect(withTerminalNotifier!.command).toBe(
      "/opt/homebrew/bin/terminal-notifier",
    );

    const withOsascript = buildNotifyCommand(
      "Agy Code — Done",
      "Build finished",
      "darwin",
      {},
      {
        macOSNotifierAppPath: null,
        terminalNotifierPath: null,
        launchUri: "vscode://boymep.agy-code/focus",
      },
    );
    expect(withOsascript).not.toBeNull();
    expect(withOsascript!.command).toBe("osascript");
  });

  it("uses terminal-notifier with -open when launchUri is provided on darwin", () => {
    const spec = buildNotifyCommand(
      "Agy Code — Done",
      "Build finished",
      "darwin",
      { PATH: "/opt/homebrew/bin" },
      {
        terminalNotifierPath: "/opt/homebrew/bin/terminal-notifier",
        launchUri: "vscode://boymep.agy-code/focus?session=abc",
        darwinBundleId: "com.microsoft.VSCode",
      },
    );

    expect(spec).not.toBeNull();
    expect(spec!.command).toBe("/opt/homebrew/bin/terminal-notifier");
    expect(spec!.args).toEqual([
      "-title",
      "Agy Code — Done",
      "-message",
      "Build finished",
      "-open",
      "vscode://boymep.agy-code/focus?session=abc",
    ]);
    expect(spec!.args).not.toContain("-activate");
    expect(spec!.args).not.toContain("-sound");
  });

  it("uses terminal-notifier with -activate when darwinBundleId is provided without launchUri on darwin", () => {
    const spec = buildNotifyCommand(
      "Agy Code — Done",
      "Build finished",
      "darwin",
      {},
      {
        terminalNotifierPath: "/usr/local/bin/terminal-notifier",
        darwinBundleId: "com.microsoft.VSCode",
      },
    );

    expect(spec).not.toBeNull();
    expect(spec!.command).toBe("/usr/local/bin/terminal-notifier");
    expect(spec!.args).toEqual([
      "-title",
      "Agy Code — Done",
      "-message",
      "Build finished",
      "-activate",
      "com.microsoft.VSCode",
    ]);
    expect(spec!.args).not.toContain("-open");
  });

  it("falls back to osascript on darwin when terminalNotifierPath is null", () => {
    const spec = buildNotifyCommand(
      "Agy Code — Done",
      "Build finished",
      "darwin",
      {},
      {
        terminalNotifierPath: null,
        launchUri: "vscode://boymep.agy-code/focus",
        darwinBundleId: "com.microsoft.VSCode",
      },
    );

    expect(spec).not.toBeNull();
    expect(spec!.command).toBe("osascript");
  });

  it("builds a silent WinRT Toast PowerShell command with protocol launch attributes and AUMID fallback on win32", () => {
    const spec = buildNotifyCommand(
      "Agy Code — Approval needed",
      "Run npm test",
      "win32",
      {
        PATH: "C:\\Windows\\System32",
        AGY_NOTIFY_LAUNCH: "stale://should-be-cleared",
        AGY_NOTIFY_AUMID: "Stale.Aumid",
      },
    );

    expect(spec).not.toBeNull();
    expect(spec!.command).toBe("powershell.exe");
    expect(spec!.args.slice(0, 3)).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-Command",
    ]);
    const script = spec!.args[3];
    // No unescaped double quotes inside -Command script (PowerShell CLI strips them).
    expect(script).not.toContain('"');
    expect(script).toContain("ToastNotificationManager");
    expect(script).toContain("ToastText02");
    expect(script).toContain(
      "$xml.CreateTextNode([string]$env:AGY_NOTIFY_TITLE)",
    );
    expect(script).toContain(
      "$xml.CreateTextNode([string]$env:AGY_NOTIFY_BODY)",
    );
    expect(script).toContain("if ($env:AGY_NOTIFY_LAUNCH)");
    expect(script).toContain(
      "$xml.DocumentElement.SetAttribute('activationType', 'protocol')",
    );
    expect(script).toContain(
      "$xml.DocumentElement.SetAttribute('launch', [string]$env:AGY_NOTIFY_LAUNCH)",
    );
    expect(script).toContain("CreateElement('audio')");
    expect(script).toContain("SetAttribute('silent', 'true')");
    expect(script).toContain("$xml.DocumentElement.AppendChild($audio)");
    expect(script).toContain(`$fallbackAumid = '${WINDOWS_FALLBACK_AUMID}'`);
    expect(script).toContain("if ($env:AGY_NOTIFY_AUMID)");
    expect(script).toContain("HKCU:\\Software\\Classes\\AppUserModelId\\");
    expect(script).toContain("HKLM:\\Software\\Classes\\AppUserModelId\\");
    expect(script).toContain("Get-StartApps");
    expect(script).toContain("CreateToastNotifier($aumid).Show($toast)");
    expect(script).toContain(
      "CreateToastNotifier($fallbackAumid).Show($toast)",
    );
    expect(spec!.env.PATH).toBe("C:\\Windows\\System32");
    expect(spec!.env.AGY_NOTIFY_TITLE).toBe("Agy Code — Approval needed");
    expect(spec!.env.AGY_NOTIFY_BODY).toBe("Run npm test");
    expect(spec!.env.AGY_NOTIFY_LAUNCH).toBeUndefined();
    expect(spec!.env.AGY_NOTIFY_AUMID).toBeUndefined();
  });

  it("passes AGY_NOTIFY_LAUNCH and AGY_NOTIFY_AUMID via env vars on win32", () => {
    const spec = buildNotifyCommand(
      "Agy Code — Done",
      "Task finished",
      "win32",
      { PATH: "C:\\Windows\\System32" },
      {
        launchUri: "vscode://boymep.agy-code/focus?session=s1\r\n",
        appUserModelId: "Microsoft.VisualStudioCode\n",
      },
    );

    expect(spec).not.toBeNull();
    expect(spec!.env.AGY_NOTIFY_LAUNCH).toBe(
      "vscode://boymep.agy-code/focus?session=s1",
    );
    expect(spec!.env.AGY_NOTIFY_AUMID).toBe("Microsoft.VisualStudioCode");
    expect(spec!.args[3]).not.toContain("Microsoft.VisualStudioCode");
    expect(spec!.args[3]).not.toContain("vscode://boymep.agy-code");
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

  it("never interpolates untrusted text or options into script code", () => {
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

    const win = buildNotifyCommand(payload, payload, "win32", {}, {
      launchUri: `vscode://boymep.agy-code/focus?x=${payload}`,
      appUserModelId: payload,
    });
    expect(win).not.toBeNull();
    expect(win!.args.join(" ")).not.toContain("rm -rf");
    expect(win!.args.join(" ")).not.toContain("$(calc)");
    expect(win!.env.AGY_NOTIFY_TITLE).toBe(payload);
    expect(win!.env.AGY_NOTIFY_BODY).toBe(payload);
    expect(win!.env.AGY_NOTIFY_LAUNCH).toBe(
      `vscode://boymep.agy-code/focus?x=${payload}`,
    );
    expect(win!.env.AGY_NOTIFY_AUMID).toBe(payload);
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
    vi.stubEnv("PATH", "");

    const child = Object.assign(new EventEmitter(), {
      kill: vi.fn(),
    });
    spawnMock.mockReturnValue(child);

    sendNativeNotification("Agy Code — Done", "Task finished", {
      macOSNotifierAppPath: null,
      terminalNotifierPath: null,
    });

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

  it("prefers bundled AgyCodeNotifier.app on darwin by default via /usr/bin/open -g -n -a and does not fall back on exit code 0", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock.mockReturnValueOnce(child);

    const expectedApp = path.resolve(
      __dirname,
      "..",
      "..",
      "vendor",
      "mac.noindex",
      "AgyCodeNotifier.app",
    );

    sendNativeNotification("Agy Code — Done", "All tests passed", {
      launchUri: "vscode://boymep.agy-code/focus?session=s1",
      darwinBundleId: "com.microsoft.VSCode",
    });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0][0]).toBe("/usr/bin/open");
    expect(spawnMock.mock.calls[0][1]).toEqual([
      "-g",
      "-n",
      "-a",
      expectedApp,
      "--args",
      "-title",
      "Agy Code — Done",
      "-message",
      "All tests passed",
      "-open",
      "vscode://boymep.agy-code/focus?session=s1",
      "-activate",
      "com.microsoft.VSCode",
    ]);

    child.emit("exit", 0, null);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it("falls back once to terminal-notifier when /usr/bin/open emits error on darwin", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const binDir = makeTempDir();
    const binPath = path.join(binDir, "terminal-notifier");
    fs.writeFileSync(binPath, "#!/bin/sh\n", "utf8");
    try {
      fs.chmodSync(binPath, 0o755);
    } catch {}
    vi.stubEnv("PATH", binDir);

    const openChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    const fallbackChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock
      .mockReturnValueOnce(openChild)
      .mockReturnValueOnce(fallbackChild);

    sendNativeNotification("Agy Code — Done", "Fallback via error", {
      launchUri: "vscode://boymep.agy-code/focus?session=s2",
    });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0][0]).toBe("/usr/bin/open");

    openChild.emit("error", new Error("ENOENT"));
    // Subsequent non-zero exit must not trigger a second fallback.
    openChild.emit("exit", 1, null);

    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(spawnMock.mock.calls[1][0]).toBe(binPath);
    expect(spawnMock.mock.calls[1][1]).toEqual([
      "-title",
      "Agy Code — Done",
      "-message",
      "Fallback via error",
      "-open",
      "vscode://boymep.agy-code/focus?session=s2",
    ]);

    fallbackChild.emit("exit", 0, null);
  });

  it("falls back once to osascript when /usr/bin/open exits with non-zero code on darwin", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    vi.stubEnv("PATH", "");

    const openChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    const fallbackChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock
      .mockReturnValueOnce(openChild)
      .mockReturnValueOnce(fallbackChild);

    sendNativeNotification("Agy Code — Done", "Fallback via exit code", {
      terminalNotifierPath: null,
      macOSNotifierAppPath: "/custom/AgyCodeNotifier.app",
    });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0][0]).toBe("/usr/bin/open");

    openChild.emit("exit", 1, null);
    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(spawnMock.mock.calls[1][0]).toBe("osascript");

    fallbackChild.emit("exit", 0, null);
  });

  it("falls back once when spawning /usr/bin/open throws synchronously on darwin", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    vi.stubEnv("PATH", "");

    const fallbackChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock
      .mockImplementationOnce(() => {
        throw new Error("EACCES");
      })
      .mockReturnValueOnce(fallbackChild);

    expect(() =>
      sendNativeNotification("Agy Code — Done", "Fallback via throw", {
        terminalNotifierPath: null,
        macOSNotifierAppPath: "/custom/AgyCodeNotifier.app",
      }),
    ).not.toThrow();

    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(spawnMock.mock.calls[0][0]).toBe("/usr/bin/open");
    expect(spawnMock.mock.calls[1][0]).toBe("osascript");

    fallbackChild.emit("exit", 0, null);
  });

  it("falls back once when /usr/bin/open is killed by timeout/signal on darwin", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    vi.stubEnv("PATH", "");

    const openChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    const fallbackChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock
      .mockReturnValueOnce(openChild)
      .mockReturnValueOnce(fallbackChild);

    sendNativeNotification("Agy Code — Done", "Fallback via signal", {
      terminalNotifierPath: null,
      macOSNotifierAppPath: "/custom/AgyCodeNotifier.app",
    });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0][0]).toBe("/usr/bin/open");

    openChild.emit("exit", null, "SIGTERM");
    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(spawnMock.mock.calls[1][0]).toBe("osascript");

    fallbackChild.emit("exit", 0, null);
  });

  it("caches null for a failing auto-detected bundled app and skips /usr/bin/open until clearNotificationCaches()", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const binDir = makeTempDir();
    const binPath = path.join(binDir, "terminal-notifier");
    fs.writeFileSync(binPath, "#!/bin/sh\n", "utf8");
    try {
      fs.chmodSync(binPath, 0o755);
    } catch {}
    vi.stubEnv("PATH", binDir);

    const openChild1 = Object.assign(new EventEmitter(), { kill: vi.fn() });
    const fallbackChild1 = Object.assign(new EventEmitter(), { kill: vi.fn() });
    const directFallbackChild = Object.assign(new EventEmitter(), {
      kill: vi.fn(),
    });
    const openChild2 = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock
      .mockReturnValueOnce(openChild1)
      .mockReturnValueOnce(fallbackChild1)
      .mockReturnValueOnce(directFallbackChild)
      .mockReturnValueOnce(openChild2);

    sendNativeNotification("Agy Code — Done", "First attempt", {
      launchUri: "vscode://boymep.agy-code/focus?session=s1",
    });
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0][0]).toBe("/usr/bin/open");

    openChild1.emit("exit", 1, null);
    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(spawnMock.mock.calls[1][0]).toBe(binPath);
    fallbackChild1.emit("exit", 0, null);

    // Subsequent notification skips /usr/bin/open and goes straight to fallback.
    sendNativeNotification("Agy Code — Done", "Second attempt", {
      launchUri: "vscode://boymep.agy-code/focus?session=s2",
    });
    expect(spawnMock).toHaveBeenCalledTimes(3);
    expect(spawnMock.mock.calls[2][0]).toBe(binPath);
    directFallbackChild.emit("exit", 0, null);

    // After clearing caches, bundled app detection retries /usr/bin/open.
    clearNotificationCaches();
    sendNativeNotification("Agy Code — Done", "After cache clear");
    expect(spawnMock).toHaveBeenCalledTimes(4);
    expect(spawnMock.mock.calls[3][0]).toBe("/usr/bin/open");
    openChild2.emit("exit", 0, null);
  });

  it("auto-detects terminal-notifier on PATH once on darwin and caches the result", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const binDir = makeTempDir();
    const binPath = path.join(binDir, "terminal-notifier");
    fs.writeFileSync(binPath, "#!/bin/sh\n", "utf8");
    try {
      fs.chmodSync(binPath, 0o755);
    } catch {}
    vi.stubEnv("PATH", binDir);

    const firstChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    const secondChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock.mockReturnValueOnce(firstChild).mockReturnValueOnce(secondChild);

    sendNativeNotification("Agy Code — Done", "First", {
      macOSNotifierAppPath: null,
      launchUri: "vscode://boymep.agy-code/focus?session=s1",
    });

    // Removing the binary does not affect the second call because PATH lookup is cached.
    fs.rmSync(binPath);
    sendNativeNotification("Agy Code — Done", "Second", {
      macOSNotifierAppPath: null,
      darwinBundleId: "com.microsoft.VSCode",
    });

    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(spawnMock.mock.calls[0][0]).toBe(binPath);
    expect(spawnMock.mock.calls[0][1]).toEqual([
      "-title",
      "Agy Code — Done",
      "-message",
      "First",
      "-open",
      "vscode://boymep.agy-code/focus?session=s1",
    ]);
    expect(spawnMock.mock.calls[1][0]).toBe(binPath);
    expect(spawnMock.mock.calls[1][1]).toEqual([
      "-title",
      "Agy Code — Done",
      "-message",
      "Second",
      "-activate",
      "com.microsoft.VSCode",
    ]);

    firstChild.emit("exit", 0, null);
    secondChild.emit("exit", 0, null);
  });

  it("forwards launchUri and appUserModelId env vars on win32", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const winChild = Object.assign(new EventEmitter(), { kill: vi.fn() });
    spawnMock.mockReturnValueOnce(winChild);

    sendNativeNotification("Agy Code — Done", "Finished", {
      launchUri: "vscode://boymep.agy-code/focus?session=abc",
      appUserModelId: "Microsoft.VisualStudioCode",
    });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [command, , opts] = spawnMock.mock.calls[0];
    expect(command).toBe("powershell.exe");
    expect(opts.env.AGY_NOTIFY_LAUNCH).toBe(
      "vscode://boymep.agy-code/focus?session=abc",
    );
    expect(opts.env.AGY_NOTIFY_AUMID).toBe("Microsoft.VisualStudioCode");
    winChild.emit("exit", 0, null);
  });

  it("uses a 5s timeout on darwin and a 15s timeout on win32, and swallows spawn errors", () => {
    vi.useFakeTimers();

    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    vi.stubEnv("PATH", "");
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
