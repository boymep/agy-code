import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { configStore, execFileMock } = vi.hoisted(() => ({
  configStore: {
    values: {} as Record<string, unknown>,
  },
  execFileMock: vi.fn<
    (
      file: string,
      args: string[],
      options: unknown,
    ) => Promise<{ stdout: string; stderr: string }>
  >(),
}));

vi.mock("node:child_process", () => ({
  execFile: Object.assign(vi.fn(), {
    [Symbol.for("nodejs.util.promisify.custom")]: execFileMock,
  }),
}));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      get: <T>(key: string, defaultValue: T): T =>
        key in configStore.values
          ? (configStore.values[key] as T)
          : defaultValue,
    }),
  },
}));

import {
  REMOTE_DASHBOARD_URL,
  addPermissionRule,
  formatSettingUpdateError,
  getRemoteControlStatus,
  listSessionArtifacts,
  mergeServerRemoteStatus,
  parseMcpListOutput,
  parsePluginListOutput,
  parseRemoteControlOutput,
  parseServerRemoteStatus,
  readPermissionsConfig,
  readQueueBehavior,
  removePermissionRule,
  resolveBrainDir,
  restartRemoteControl,
  setPermissionFlag,
  startRemoteControl,
  stopRemoteControl,
} from "../panels";

describe("parseMcpListOutput", () => {
  it("parses stdio, disabled, and http rows from agy mcp list table", () => {
    const raw = [
      "NAME        TYPE   STATUS    COMMAND/URL",
      "acme-chat   stdio  enabled   /usr/bin/env npx -y @acme/chat-mcp",
      "figma       http   disabled  https://mcp.figma.example/sse",
      "git-tools   stdio  enabled   /usr/local/bin/git-mcp",
    ].join("\n");

    expect(parseMcpListOutput(raw)).toEqual([
      {
        name: "acme-chat",
        type: "stdio",
        enabled: true,
        target: "/usr/bin/env npx -y @acme/chat-mcp",
      },
      {
        name: "figma",
        type: "http",
        enabled: false,
        target: "https://mcp.figma.example/sse",
      },
      {
        name: "git-tools",
        type: "stdio",
        enabled: true,
        target: "/usr/local/bin/git-mcp",
      },
    ]);
  });

  it("returns empty array for empty output, header-only, or empty-state message", () => {
    expect(parseMcpListOutput("")).toEqual([]);
    expect(parseMcpListOutput("No MCP servers configured.\n")).toEqual([]);
    expect(
      parseMcpListOutput("NAME        TYPE   STATUS   COMMAND/URL\n"),
    ).toEqual([]);
  });

  it("skips malformed or log lines", () => {
    const raw = [
      "[info] loading config",
      "NAME  TYPE  STATUS  COMMAND/URL",
      "onlytwo columns",
      "badrow stdio unknown /bin/true",
      "valid  http  enabled https://example.test/mcp",
    ].join("\n");

    expect(parseMcpListOutput(raw)).toEqual([
      {
        name: "valid",
        type: "http",
        enabled: true,
        target: "https://example.test/mcp",
      },
    ]);
  });
});

describe("parsePluginListOutput", () => {
  it("parses empty and populated JSON arrays", () => {
    expect(parsePluginListOutput("[]")).toEqual([]);

    const raw = JSON.stringify([
      {
        name: "code-review",
        displayName: "Code Review",
        version: "1.2.0",
        description: "Automated PR checks",
        enabled: true,
      },
      {
        name: "minimal",
        enabled: false,
      },
      {
        name: "",
        enabled: true,
      },
    ]);

    expect(parsePluginListOutput(raw)).toEqual([
      {
        name: "code-review",
        displayName: "Code Review",
        version: "1.2.0",
        description: "Automated PR checks",
        enabled: true,
      },
      {
        name: "minimal",
        enabled: false,
      },
    ]);
  });

  it("extracts JSON array wrapped in log lines", () => {
    const raw =
      '[info] initializing\n[{"name":"alpha","enabled":1,"version":"0.1.0"}]\n[info] done\n';

    expect(parsePluginListOutput(raw)).toEqual([
      {
        name: "alpha",
        version: "0.1.0",
        enabled: true,
      },
    ]);
  });

  it("returns empty array for malformed or non-array payloads", () => {
    expect(parsePluginListOutput("")).toEqual([]);
    expect(parsePluginListOutput("not json")).toEqual([]);
    expect(parsePluginListOutput("{ broken")).toEqual([]);
    expect(parsePluginListOutput('{"name":"not-an-array"}')).toEqual([]);
  });
});

describe("permissions settings helpers", () => {
  const dirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "agy-panels-test-"));
    dirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    await Promise.all(
      dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("returns empty defaults when settings file does not exist", async () => {
    const dir = await makeTempDir();
    const settingsPath = join(dir, "missing", "settings.json");

    expect(await readPermissionsConfig(settingsPath)).toEqual({
      allow: [],
      ask: [],
      deny: [],
      allowNonWorkspaceAccess: false,
      enableTerminalSandbox: false,
      settingsPath,
    });
  });

  it("adds, deduplicates, and removes rules while preserving unknown keys", async () => {
    const dir = await makeTempDir();
    const settingsPath = join(dir, "settings.json");
    const initial = {
      theme: "dark",
      model: "gemini-2.5-pro",
      permissions: {
        allow: ["Read(*)"],
        customKey: { nested: true },
      },
      extraFlag: 42,
    };
    await writeFile(settingsPath, JSON.stringify(initial, null, 2), "utf8");

    const afterAdd = await addPermissionRule(
      settingsPath,
      "allow",
      "  Bash(git status)  ",
    );
    expect(afterAdd).toEqual({
      allow: ["Read(*)", "Bash(git status)"],
      ask: [],
      deny: [],
      allowNonWorkspaceAccess: false,
      enableTerminalSandbox: false,
      settingsPath,
    });

    const afterDup = await addPermissionRule(
      settingsPath,
      "allow",
      "Bash(git status)",
    );
    expect(afterDup.allow).toEqual(["Read(*)", "Bash(git status)"]);

    const afterEmpty = await addPermissionRule(settingsPath, "deny", "   ");
    expect(afterEmpty.deny).toEqual([]);

    const afterRemove = await removePermissionRule(
      settingsPath,
      "allow",
      "Read(*)",
    );
    expect(afterRemove.allow).toEqual(["Bash(git status)"]);

    const persisted = JSON.parse(await readFile(settingsPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(persisted.theme).toBe("dark");
    expect(persisted.model).toBe("gemini-2.5-pro");
    expect(persisted.extraFlag).toBe(42);
    expect((persisted.permissions as Record<string, unknown>).customKey).toEqual(
      { nested: true },
    );
  });

  it("creates parent directories and updates permission flags while preserving existing keys", async () => {
    const dir = await makeTempDir();
    const settingsPath = join(dir, "nested", "dir", "settings.json");

    const added = await addPermissionRule(settingsPath, "ask", "Edit(*)");
    expect(added.ask).toEqual(["Edit(*)"]);

    const withWorkspace = await setPermissionFlag(
      settingsPath,
      "allowNonWorkspaceAccess",
      true,
    );
    expect(withWorkspace.allowNonWorkspaceAccess).toBe(true);
    expect(withWorkspace.enableTerminalSandbox).toBe(false);
    expect(withWorkspace.ask).toEqual(["Edit(*)"]);

    const withSandbox = await setPermissionFlag(
      settingsPath,
      "enableTerminalSandbox",
      true,
    );
    expect(withSandbox.allowNonWorkspaceAccess).toBe(true);
    expect(withSandbox.enableTerminalSandbox).toBe(true);

    const persisted = JSON.parse(await readFile(settingsPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(persisted).toEqual({
      permissions: {
        ask: ["Edit(*)"],
      },
      allowNonWorkspaceAccess: true,
      enableTerminalSandbox: true,
    });
  });
});

describe("parseRemoteControlOutput", () => {
  it("parses not running status with unassigned instance name", () => {
    const raw = [
      "Daemon status: not running",
      "Instance name: not assigned yet; the daemon generates one on its first start.",
    ].join("\n");

    expect(parseRemoteControlOutput(raw)).toEqual({
      running: false,
      statusText: "not running",
      dashboardUrl: REMOTE_DASHBOARD_URL,
      rawOutput: raw,
    });
  });

  it("parses running status with assigned instance name", () => {
    const raw = [
      "Daemon status: running",
      "Instance name: macbook-work",
    ].join("\n");

    expect(parseRemoteControlOutput(raw)).toEqual({
      running: true,
      statusText: "running",
      instanceName: "macbook-work",
      dashboardUrl: REMOTE_DASHBOARD_URL,
      rawOutput: raw,
    });
  });

  it("extracts custom URL and strips trailing punctuation", () => {
    const raw = [
      "Daemon status: active",
      "Instance name: dev-box",
      "Open https://remote.antigravity.google/s/abc123.,;: to connect.",
    ].join("\n");

    expect(parseRemoteControlOutput(raw)).toEqual({
      running: true,
      statusText: "active",
      instanceName: "dev-box",
      dashboardUrl: "https://remote.antigravity.google/s/abc123",
      rawOutput: raw,
    });
  });

  it("uses fallback URL when stdout contains no URL", () => {
    const raw = "Daemon status: started\nInstance name: studio\n";
    const fallbackUrl = "https://antigravity.google/remote/from-start";

    expect(parseRemoteControlOutput(raw, fallbackUrl)).toEqual({
      running: true,
      statusText: "started",
      instanceName: "studio",
      dashboardUrl: fallbackUrl,
      rawOutput: raw.trim(),
    });
  });

  it("handles empty and unexpected output", () => {
    expect(parseRemoteControlOutput("   \n  ")).toEqual({
      running: false,
      statusText: "Unknown",
      dashboardUrl: REMOTE_DASHBOARD_URL,
    });

    expect(parseRemoteControlOutput("Stopped by user\n")).toEqual({
      running: false,
      statusText: "Stopped by user",
      dashboardUrl: REMOTE_DASHBOARD_URL,
      rawOutput: "Stopped by user",
    });
  });

  it("parses Daemon state/pid output and strips parenthetical URL from instance name", () => {
    const raw = [
      "Daemon state = running",
      "Daemon pid = 4321",
      "Instance name: Dani (find it at https://antigravity.google.com)",
    ].join("\n");

    expect(parseRemoteControlOutput(raw)).toEqual({
      running: true,
      statusText: "running",
      instanceName: "Dani",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: raw,
    });
  });

  it("parses macOS launchctl print output", () => {
    const runningRaw = [
      "gui/501/com.google.antigravity.remote-control = {",
      "    active count = 1",
      "    state = running",
      "    pid = 8812",
      "}",
    ].join("\n");

    expect(parseRemoteControlOutput(runningRaw)).toEqual({
      running: true,
      statusText: "running",
      dashboardUrl: REMOTE_DASHBOARD_URL,
      rawOutput: runningRaw,
    });

    const pidOnlyRaw = [
      "gui/501/com.google.antigravity.remote-control = {",
      "    active count = 1",
      "    pid = 8812",
      "}",
    ].join("\n");

    expect(parseRemoteControlOutput(pidOnlyRaw)).toEqual({
      running: true,
      statusText: "running",
      dashboardUrl: REMOTE_DASHBOARD_URL,
      rawOutput: pidOnlyRaw,
    });

    const idleRaw = [
      "gui/501/com.google.antigravity.remote-control = {",
      "    active count = 0",
      "    state = waiting",
      "}",
    ].join("\n");

    expect(parseRemoteControlOutput(idleRaw).running).toBe(false);
  });

  it("parses Linux systemctl active and inactive outputs", () => {
    const activeRaw = [
      "● agy-remote-control.service - Antigravity Remote Control",
      "     Loaded: loaded (/etc/systemd/user/agy-remote-control.service; enabled)",
      "     Active: active (running) since Mon 2026-04-20 10:00:00 UTC; 2h ago",
    ].join("\n");

    expect(parseRemoteControlOutput(activeRaw)).toEqual({
      running: true,
      statusText: "active (running) since Mon 2026-04-20 10:00:00 UTC; 2h ago",
      dashboardUrl: REMOTE_DASHBOARD_URL,
      rawOutput: activeRaw,
    });

    const inactiveRaw = [
      "○ agy-remote-control.service - Antigravity Remote Control",
      "     Loaded: loaded (/etc/systemd/user/agy-remote-control.service; disabled)",
      "     Active: inactive (dead)",
    ].join("\n");

    expect(parseRemoteControlOutput(inactiveRaw)).toEqual({
      running: false,
      statusText: "inactive (dead)",
      dashboardUrl: REMOTE_DASHBOARD_URL,
      rawOutput: inactiveRaw,
    });
  });

  it("parses English Windows schtasks output", () => {
    const runningRaw = [
      "Folder: \\",
      "HostName:      WORKSTATION",
      "TaskName:      \\AntigravityRemoteControl",
      "Status:        Running",
    ].join("\n");

    expect(parseRemoteControlOutput(runningRaw)).toEqual({
      running: true,
      statusText: "Running",
      dashboardUrl: REMOTE_DASHBOARD_URL,
      rawOutput: runningRaw,
    });

    const readyRaw = [
      "Folder: \\",
      "HostName:      WORKSTATION",
      "TaskName:      \\AntigravityRemoteControl",
      "Status:        Ready",
    ].join("\n");

    expect(parseRemoteControlOutput(readyRaw)).toEqual({
      running: false,
      statusText: "Ready",
      dashboardUrl: REMOTE_DASHBOARD_URL,
      rawOutput: readyRaw,
    });
  });

  it("parses Russian Windows schtasks output", () => {
    const runningRaw = [
      "Имя узла:      PC",
      "Имя задачи:    \\AntigravityRemoteControl",
      "Состояние:     Выполняется",
      "Instance name: Dani (find it at https://antigravity.google.com)",
    ].join("\n");

    expect(parseRemoteControlOutput(runningRaw)).toEqual({
      running: true,
      statusText: "Выполняется",
      instanceName: "Dani",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: runningRaw,
    });

    const readyRaw = [
      "Имя узла:      PC",
      "Состояние:     Готово",
    ].join("\n");

    expect(parseRemoteControlOutput(readyRaw)).toEqual({
      running: false,
      statusText: "Готово",
      dashboardUrl: REMOTE_DASHBOARD_URL,
      rawOutput: readyRaw,
    });
  });

  it("keeps cleaned instance name and URL when daemon is not running", () => {
    const raw = [
      "Daemon status: not running",
      "Instance name: Dani (find it at https://antigravity.google.com)",
    ].join("\n");

    expect(parseRemoteControlOutput(raw)).toEqual({
      running: false,
      statusText: "not running",
      instanceName: "Dani",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: raw,
    });
  });

  it("parses Windows not registered output with instance name and account", () => {
    const raw = [
      "Daemon status: not registered",
      "Instance name: WorkPC (find it at https://antigravity.google.com)",
      "Signed in as: user@example.com",
    ].join("\n");

    expect(parseRemoteControlOutput(raw)).toEqual({
      running: false,
      statusText: "not registered",
      instanceName: "WorkPC",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: raw,
    });
  });
});

describe("parseServerRemoteStatus and mergeServerRemoteStatus", () => {
  const remoteNotRegistered = parseRemoteControlOutput(
    [
      "Daemon status: not registered",
      "Instance name: WorkPC (find it at https://antigravity.google.com)",
      "Signed in as: user@example.com",
    ].join("\n"),
  );

  it("detects running remote-control server with PID and merges into remote status", () => {
    const serverOut = [
      "Status: running",
      "PID: 4188",
      "Address: http://127.0.0.1:55358",
      "Mode: remote-control",
      "Version: 1.6.2",
      "Active turns: 0",
    ].join("\n");

    expect(parseServerRemoteStatus(serverOut)).toEqual({
      running: true,
      statusText: "running (PID 4188)",
      rawOutput: serverOut,
    });

    expect(mergeServerRemoteStatus(remoteNotRegistered, serverOut)).toEqual({
      running: true,
      statusText: "running (PID 4188)",
      instanceName: "WorkPC",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: `${remoteNotRegistered.rawOutput}\n\n${serverOut}`,
    });
  });

  it("returns running without PID suffix when PID is absent", () => {
    const serverOut = "Status: running\nMode: remote-control\n";

    expect(parseServerRemoteStatus(serverOut)).toEqual({
      running: true,
      statusText: "running",
      rawOutput: serverOut.trim(),
    });
  });

  it("treats running local server without remote-control mode as not running", () => {
    const localServerOut = [
      "Status: running",
      "PID: 4188",
      "Mode: local",
    ].join("\n");

    expect(parseServerRemoteStatus(localServerOut)).toEqual({
      running: false,
      rawOutput: localServerOut,
    });
    expect(mergeServerRemoteStatus(remoteNotRegistered, localServerOut)).toBe(
      remoteNotRegistered,
    );

    const noModeOut = "Status: running\nPID: 4188";
    expect(parseServerRemoteStatus(noModeOut).running).toBe(false);
    expect(mergeServerRemoteStatus(remoteNotRegistered, noModeOut)).toBe(
      remoteNotRegistered,
    );
  });

  it("treats inactive and empty server status as not running", () => {
    expect(parseServerRemoteStatus("Status: inactive\n")).toEqual({
      running: false,
      rawOutput: "Status: inactive",
    });
    expect(
      mergeServerRemoteStatus(remoteNotRegistered, "Status: inactive"),
    ).toBe(remoteNotRegistered);

    expect(parseServerRemoteStatus("   \n")).toEqual({ running: false });
  });

  it("returns remote status unchanged when already running", () => {
    const runningRemote = parseRemoteControlOutput(
      "Daemon status: running\nInstance name: WorkPC",
    );
    const serverOut = "Status: running\nPID: 4188\nMode: remote-control";

    expect(mergeServerRemoteStatus(runningRemote, serverOut)).toBe(
      runningRemote,
    );
  });
});

describe("remote control CLI helpers", () => {
  const notRegisteredOut = [
    "Daemon status: not registered",
    "Instance name: WorkPC (find it at https://antigravity.google.com)",
    "Signed in as: user@example.com",
  ].join("\n");

  const runningServerOut = [
    "Status: running",
    "PID: 4188",
    "Address: http://127.0.0.1:55358",
    "Mode: remote-control",
    "Version: 1.6.2",
    "Active turns: 0",
  ].join("\n");

  afterEach(() => {
    vi.useRealTimers();
    execFileMock.mockReset();
    configStore.values = {};
  });

  it("getRemoteControlStatus falls back to agy server status when not registered", async () => {
    configStore.values.binaryPath = "agy";
    execFileMock.mockImplementation(async (_file, args) => {
      if (args.join(" ") === "remote-control status") {
        return { stdout: notRegisteredOut, stderr: "" };
      }
      if (args.join(" ") === "server status") {
        return { stdout: runningServerOut, stderr: "" };
      }
      throw new Error(`Unexpected args: ${args.join(" ")}`);
    });

    const status = await getRemoteControlStatus();

    expect(status).toEqual({
      running: true,
      statusText: "running (PID 4188)",
      instanceName: "WorkPC",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: `${notRegisteredOut}\n\n${runningServerOut}`,
    });
    expect(execFileMock.mock.calls.map(([, args]) => args)).toEqual([
      ["remote-control", "status"],
      ["server", "status"],
    ]);
  });

  it("getRemoteControlStatus ignores agy server status errors cleanly", async () => {
    configStore.values.binaryPath = "agy";
    execFileMock.mockImplementation(async (_file, args) => {
      if (args.join(" ") === "remote-control status") {
        return { stdout: notRegisteredOut, stderr: "" };
      }
      if (args.join(" ") === "server status") {
        throw Object.assign(new Error("exit 1"), { stderr: "unknown command" });
      }
      throw new Error(`Unexpected args: ${args.join(" ")}`);
    });

    const status = await getRemoteControlStatus();

    expect(status).toEqual({
      running: false,
      statusText: "not registered",
      instanceName: "WorkPC",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: notRegisteredOut,
    });
  });

  it("startRemoteControl detects running once agy server status flips to remote-control", async () => {
    vi.useFakeTimers();
    configStore.values.binaryPath = "agy";
    let serverChecks = 0;

    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "remote-control start --name WorkPC") {
        return {
          stdout: "Access is denied.\nRemote-control daemon started.\n",
          stderr: "",
        };
      }
      if (cmd === "remote-control status") {
        return { stdout: notRegisteredOut, stderr: "" };
      }
      if (cmd === "server status") {
        serverChecks += 1;
        return {
          stdout: serverChecks < 3 ? "Status: inactive\n" : runningServerOut,
          stderr: "",
        };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const promise = startRemoteControl("WorkPC");
    await vi.runAllTimersAsync();
    const status = await promise;

    expect(serverChecks).toBe(3);
    expect(status).toEqual({
      running: true,
      statusText: "running (PID 4188)",
      instanceName: "WorkPC",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: `${notRegisteredOut}\n\n${runningServerOut}`,
    });
  });

  it("startRemoteControl preserves start warnings in rawOutput when daemon started but still inactive", async () => {
    vi.useFakeTimers();
    configStore.values.binaryPath = "agy";
    const startOut = [
      "schtasks failed: Access is denied.",
      "Falling back to HKCU Run key.",
      "Remote-control daemon started.",
    ].join("\n");

    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "remote-control start") {
        return { stdout: startOut, stderr: "" };
      }
      if (cmd === "remote-control status") {
        return { stdout: notRegisteredOut, stderr: "" };
      }
      if (cmd === "server status") {
        return { stdout: "Status: inactive\n", stderr: "" };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const promise = startRemoteControl();
    await vi.runAllTimersAsync();
    const status = await promise;

    expect(status).toEqual({
      running: false,
      statusText: "not registered",
      instanceName: "WorkPC",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: `${startOut}\n\n${notRegisteredOut}`,
    });
  });

  it("startRemoteControl throws when start outputs unexpected text while still not running", async () => {
    vi.useFakeTimers();
    configStore.values.binaryPath = "agy";
    const unexpectedOut = "Sign in required before starting remote control.";

    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "remote-control start") {
        return { stdout: unexpectedOut, stderr: "" };
      }
      if (cmd === "remote-control status") {
        return { stdout: notRegisteredOut, stderr: "" };
      }
      if (cmd === "server status") {
        return { stdout: "Status: inactive\n", stderr: "" };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const promise = startRemoteControl();
    const assertion = expect(promise).rejects.toThrow(unexpectedOut);
    await vi.runAllTimersAsync();
    await assertion;
  });

  it("stopRemoteControl falls back to agy server stop when shared server stays running", async () => {
    configStore.values.binaryPath = "agy";
    let serverRunning = true;

    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "remote-control stop") {
        return { stdout: "", stderr: "" };
      }
      if (cmd === "remote-control status") {
        return { stdout: notRegisteredOut, stderr: "" };
      }
      if (cmd === "server status") {
        return {
          stdout: serverRunning ? runningServerOut : "Status: inactive\n",
          stderr: "",
        };
      }
      if (cmd === "server stop") {
        serverRunning = false;
        return { stdout: "Server stopped.\n", stderr: "" };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const status = await stopRemoteControl();

    expect(status).toEqual({
      running: false,
      statusText: "not registered",
      instanceName: "WorkPC",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: notRegisteredOut,
    });
    expect(execFileMock.mock.calls.map(([, args]) => args)).toEqual([
      ["remote-control", "stop"],
      ["remote-control", "status"],
      ["server", "status"],
      ["server", "stop"],
      ["remote-control", "status"],
      ["server", "status"],
    ]);
  });

  it("getRemoteControlStatus preserves Dani instanceName and dashboardUrl when Windows daemon is not registered but server runs in remote-control mode", async () => {
    configStore.values.binaryPath = "agy";
    const winRemoteOut = [
      "Daemon status: not registered",
      "Instance name: Dani (find it at https://antigravity.google.com)",
    ].join("\n");
    const minimalServerOut = [
      "Status: running",
      "Mode: remote-control",
    ].join("\n");

    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "remote-control status") {
        return { stdout: winRemoteOut, stderr: "" };
      }
      if (cmd === "server status") {
        return { stdout: minimalServerOut, stderr: "" };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const status = await getRemoteControlStatus();

    expect(status).toEqual({
      running: true,
      statusText: "running",
      instanceName: "Dani",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: `${winRemoteOut}\n\n${minimalServerOut}`,
    });
  });

  it("stopRemoteControl does not call agy server stop when running server is not in remote-control mode", async () => {
    configStore.values.binaryPath = "agy";
    const daemonRunningOut = [
      "Daemon status: running",
      "Instance name: Dani (find it at https://antigravity.google.com)",
    ].join("\n");
    const localServerOut = [
      "Status: running",
      "PID: 9912",
      "Mode: local",
      "Active turns: 2",
    ].join("\n");

    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "remote-control stop") {
        return { stdout: "", stderr: "" };
      }
      if (cmd === "remote-control status") {
        return { stdout: daemonRunningOut, stderr: "" };
      }
      if (cmd === "server status") {
        return { stdout: localServerOut, stderr: "" };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const status = await stopRemoteControl();

    expect(status.running).toBe(true);
    expect(status.instanceName).toBe("Dani");
    expect(execFileMock.mock.calls.map(([, args]) => args)).toEqual([
      ["remote-control", "stop"],
      ["remote-control", "status"],
      ["server", "status"],
    ]);
  });

  it("stopRemoteControl stops server when daemon still reports running and server status confirms remote-control mode", async () => {
    configStore.values.binaryPath = "agy";
    let running = true;

    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "remote-control stop") {
        return { stdout: "", stderr: "" };
      }
      if (cmd === "remote-control status") {
        return {
          stdout: running
            ? "Daemon status: running\nInstance name: Dani (find it at https://antigravity.google.com)"
            : "Daemon status: not running\nInstance name: Dani (find it at https://antigravity.google.com)",
          stderr: "",
        };
      }
      if (cmd === "server status") {
        return {
          stdout: running ? runningServerOut : "Status: inactive\n",
          stderr: "",
        };
      }
      if (cmd === "server stop") {
        running = false;
        return { stdout: "Server stopped.\n", stderr: "" };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const status = await stopRemoteControl();

    expect(status.running).toBe(false);
    expect(status.instanceName).toBe("Dani");
    expect(execFileMock.mock.calls.map(([, args]) => args)).toEqual([
      ["remote-control", "stop"],
      ["remote-control", "status"],
      ["server", "status"],
      ["server", "stop"],
      ["remote-control", "status"],
      ["server", "status"],
    ]);
  });

  it("stopRemoteControl skips agy server stop when daemon is not registered and server runs in local mode", async () => {
    configStore.values.binaryPath = "agy";
    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "remote-control stop") {
        return { stdout: "", stderr: "" };
      }
      if (cmd === "remote-control status") {
        return { stdout: notRegisteredOut, stderr: "" };
      }
      if (cmd === "server status") {
        return {
          stdout: "Status: running\nPID: 5120\nMode: local\nActive turns: 1\n",
          stderr: "",
        };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const status = await stopRemoteControl();

    expect(status.running).toBe(false);
    expect(status.instanceName).toBe("WorkPC");
    expect(execFileMock.mock.calls.map(([, args]) => args)).toEqual([
      ["remote-control", "stop"],
      ["remote-control", "status"],
      ["server", "status"],
    ]);
  });

  it("restartRemoteControl runs agy server restart without --force when Mode: remote-control is confirmed and polls until running", async () => {
    vi.useFakeTimers();
    configStore.values.binaryPath = "agy";
    let statusChecks = 0;
    const restartedServerOut = [
      "Status: running",
      "PID: 5999",
      "Address: http://127.0.0.1:55400",
      "Mode: remote-control",
      "Version: 1.6.4",
      "Active turns: 0",
    ].join("\n");

    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "server status") {
        statusChecks += 1;
        if (statusChecks === 1) {
          return { stdout: runningServerOut, stderr: "" };
        }
        return {
          stdout: statusChecks < 3 ? "Status: inactive\n" : restartedServerOut,
          stderr: "",
        };
      }
      if (cmd === "server restart") {
        return { stdout: "Server restarted.\n", stderr: "" };
      }
      if (cmd === "remote-control status") {
        return { stdout: notRegisteredOut, stderr: "" };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const promise = restartRemoteControl();
    await vi.runAllTimersAsync();
    const status = await promise;

    expect(status).toEqual({
      running: true,
      statusText: "running (PID 5999)",
      instanceName: "WorkPC",
      dashboardUrl: "https://antigravity.google.com",
      rawOutput: `${notRegisteredOut}\n\n${restartedServerOut}`,
    });
    expect(
      execFileMock.mock.calls.some(([, args]) => args.includes("--force")),
    ).toBe(false);
    expect(
      execFileMock.mock.calls.filter(([, args]) => args.join(" ") === "server restart"),
    ).toHaveLength(1);
  });

  it("restartRemoteControl refuses without calling agy server restart when server is not in remote-control mode", async () => {
    configStore.values.binaryPath = "agy";
    const localServerOut = [
      "Status: running",
      "PID: 5120",
      "Mode: local",
      "Active turns: 0",
    ].join("\n");

    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "server status") {
        return { stdout: localServerOut, stderr: "" };
      }
      if (cmd === "remote-control status") {
        return { stdout: notRegisteredOut, stderr: "" };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const status = await restartRemoteControl();

    expect(status.running).toBe(false);
    expect(status.error).toMatch(/remote-control mode/i);
    expect(
      execFileMock.mock.calls.some(([, args]) => args.join(" ") === "server restart"),
    ).toBe(false);
  });

  it("restartRemoteControl surfaces active-turn refusal in status.error without passing --force", async () => {
    configStore.values.binaryPath = "agy";
    const activeTurnWarning =
      "Cannot restart server: 1 active turn in progress. Use --force to restart anyway.";

    execFileMock.mockImplementation(async (_file, args) => {
      const cmd = args.join(" ");
      if (cmd === "server status") {
        return { stdout: runningServerOut, stderr: "" };
      }
      if (cmd === "server restart") {
        throw Object.assign(new Error("exit 1"), { stderr: activeTurnWarning });
      }
      if (cmd === "remote-control status") {
        return { stdout: notRegisteredOut, stderr: "" };
      }
      throw new Error(`Unexpected args: ${cmd}`);
    });

    const status = await restartRemoteControl();

    expect(status.running).toBe(true);
    expect(status.error).toBe(activeTurnWarning);
    expect(
      execFileMock.mock.calls.some(([, args]) => args.includes("--force")),
    ).toBe(false);
  });
});

describe("formatSettingUpdateError", () => {
  it("returns a friendly reload message and action for unregistered configuration errors", () => {
    const err = new Error(
      "Unable to write to User Settings because agyCode.queueBehavior is not a registered configuration.",
    );
    expect(formatSettingUpdateError(err)).toEqual({
      message:
        "Reload the VS Code window to register this setting after updating Agy Code.",
      action: "reloadWindow",
    });
  });

  it("preserves generic Error messages without an action", () => {
    expect(formatSettingUpdateError(new Error("Permission denied"))).toEqual({
      message: "Permission denied",
    });
  });

  it("stringifies non-Error throws without an action", () => {
    expect(formatSettingUpdateError("Disk full")).toEqual({
      message: "Disk full",
    });
  });
});

describe("readQueueBehavior", () => {
  afterEach(() => {
    configStore.values = {};
  });

  it("defaults to interrupt when unset or unknown and respects queue", () => {
    expect(readQueueBehavior()).toBe("interrupt");

    configStore.values.queueBehavior = "invalid";
    expect(readQueueBehavior()).toBe("interrupt");

    configStore.values.queueBehavior = "queue";
    expect(readQueueBehavior()).toBe("queue");

    configStore.values.queueBehavior = "interrupt";
    expect(readQueueBehavior()).toBe("interrupt");
  });
});

describe("resolveBrainDir and listSessionArtifacts", () => {
  const dirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "agy-artifacts-test-"));
    dirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    await Promise.all(
      dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("validates sessionId in resolveBrainDir", () => {
    expect(resolveBrainDir("session-123_abc.1", "/brain")).toBe(
      join("/brain", "session-123_abc.1"),
    );
    expect(resolveBrainDir("", "/brain")).toBeNull();
    expect(resolveBrainDir("pending-1", "/brain")).toBeNull();
    expect(resolveBrainDir(".", "/brain")).toBeNull();
    expect(resolveBrainDir("..", "/brain")).toBeNull();
    expect(resolveBrainDir("../escape", "/brain")).toBeNull();
    expect(resolveBrainDir("a/b", "/brain")).toBeNull();
    expect(resolveBrainDir("a\\b", "/brain")).toBeNull();
  });

  it("lists markdown artifacts with titles, metadata summaries, filtering, and newest-first sort", async () => {
    const root = await makeTempDir();
    const sessionDir = join(root, "sess-1");
    await mkdir(join(sessionDir, ".system_generated"), { recursive: true });
    await mkdir(join(sessionDir, "scratch"), { recursive: true });

    const planPath = join(sessionDir, "plan.md");
    const walkPath = join(sessionDir, "walkthrough.md");
    const tieAPath = join(sessionDir, "alpha.md");
    const tieBPath = join(sessionDir, "beta.md");

    await writeFile(planPath, "# Implementation Plan\n\nDetails here.\n", "utf8");
    const longSummary = `\n  First summary line ${"x".repeat(200)}\nSecond line ignored`;
    await writeFile(
      `${planPath}.metadata.json`,
      JSON.stringify({ summary: longSummary }),
      "utf8",
    );

    await writeFile(walkPath, "No top-level heading here.\n## Subheading\n", "utf8");
    await writeFile(
      `${walkPath}.metadata.json`,
      JSON.stringify({ summary: "Walkthrough summary\nMore details" }),
      "utf8",
    );

    await writeFile(tieAPath, "# Alpha Report\n", "utf8");
    await writeFile(tieBPath, "# Beta Report #\n", "utf8");
    await writeFile(`${tieAPath}.metadata.json`, "{ broken json", "utf8");

    await writeFile(join(sessionDir, ".hidden.md"), "# Hidden\n", "utf8");
    await writeFile(join(sessionDir, "plan.md.resolved.0"), "# Old\n", "utf8");
    await writeFile(join(sessionDir, "plan.resolved.md"), "# Resolved\n", "utf8");
    await writeFile(join(sessionDir, "notes.txt"), "text", "utf8");
    await writeFile(join(sessionDir, ".system_generated", "sys.md"), "# Sys\n", "utf8");
    await writeFile(join(sessionDir, "scratch", "draft.md"), "# Draft\n", "utf8");

    const tOld = new Date(1_700_000_001_000);
    const tTie = new Date(1_700_000_005_000);
    const tNew = new Date(1_700_000_010_000);
    await utimes(planPath, tOld, tOld);
    await utimes(tieAPath, tTie, tTie);
    await utimes(tieBPath, tTie, tTie);
    await utimes(walkPath, tNew, tNew);

    const result = await listSessionArtifacts("sess-1", root);
    expect(result.sessionId).toBe("sess-1");
    expect(result.dir).toBe(sessionDir);
    expect(result.items.map((i) => i.name)).toEqual([
      "walkthrough.md",
      "alpha.md",
      "beta.md",
      "plan.md",
    ]);

    expect(result.items[0]).toMatchObject({
      name: "walkthrough.md",
      title: "walkthrough",
      summary: "Walkthrough summary",
      path: walkPath,
    });
    expect(result.items[1]).toMatchObject({
      name: "alpha.md",
      title: "Alpha Report",
      path: tieAPath,
    });
    expect(result.items[1].summary).toBeUndefined();
    expect(result.items[2]).toMatchObject({
      name: "beta.md",
      title: "Beta Report",
      path: tieBPath,
    });
    expect(result.items[3]).toMatchObject({
      name: "plan.md",
      title: "Implementation Plan",
      path: planPath,
    });
    expect(result.items[3].summary?.endsWith("…")).toBe(true);
    expect(result.items[3].summary?.length).toBeLessThanOrEqual(160);
    expect(result.items[3].size).toBeGreaterThan(0);
    expect(result.items[3].mtimeMs).toBeGreaterThan(0);
  });

  it("returns empty items cleanly for missing dir, pending session, or traversal sessionId", async () => {
    const root = await makeTempDir();

    expect(await listSessionArtifacts("missing-session", root)).toEqual({
      sessionId: "missing-session",
      dir: join(root, "missing-session"),
      items: [],
    });
    expect(await listSessionArtifacts("pending-1", root)).toEqual({
      sessionId: "pending-1",
      dir: "",
      items: [],
    });
    expect(await listSessionArtifacts("../etc", root)).toEqual({
      sessionId: "../etc",
      dir: "",
      items: [],
    });
  });

  it("skips YAML frontmatter and fenced code block comments when extracting titles", async () => {
    const root = await makeTempDir();
    const sessionDir = join(root, "sess-md");
    await mkdir(sessionDir, { recursive: true });

    await writeFile(
      join(sessionDir, "frontmatter.md"),
      [
        "---",
        "# frontmatter comment",
        "title: ignored",
        "---",
        "",
        "```bash",
        "# bash comment",
        "```",
        "",
        "~~~python",
        "# python comment",
        "~~~",
        "",
        "# Real Document Title",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      join(sessionDir, "only-code.md"),
      ["```sh", "# not a heading", "```"].join("\n"),
      "utf8",
    );

    const utf8BoundaryTitle = `${"a".repeat(4093)}é`;
    await writeFile(join(sessionDir, "utf8.md"), `# ${utf8BoundaryTitle}\n`, "utf8");

    const result = await listSessionArtifacts("sess-md", root);
    const byName = new Map(result.items.map((item) => [item.name, item]));
    expect(byName.get("frontmatter.md")?.title).toBe("Real Document Title");
    expect(byName.get("only-code.md")?.title).toBe("only-code");
    expect(byName.get("utf8.md")?.title).toBe("a".repeat(4093));
    expect(byName.get("utf8.md")?.title.includes("\uFFFD")).toBe(false);
  });

  it("handles an unreadable markdown file without failing other artifacts", async () => {
    const root = await makeTempDir();
    const sessionDir = join(root, "sess-perm");
    await mkdir(sessionDir, { recursive: true });

    const okPath = join(sessionDir, "ok.md");
    const lockedPath = join(sessionDir, "locked.md");
    await writeFile(okPath, "# Readable Plan\n", "utf8");
    await writeFile(lockedPath, "# Secret Title\n", "utf8");
    await chmod(lockedPath, 0o000);

    try {
      const result = await listSessionArtifacts("sess-perm", root);
      const byName = new Map(result.items.map((item) => [item.name, item]));
      expect(byName.get("ok.md")?.title).toBe("Readable Plan");
      if (process.getuid && process.getuid() !== 0) {
        expect(byName.get("locked.md")?.title).toBe("locked");
      }
    } finally {
      await chmod(lockedPath, 0o644);
    }
  });
});
