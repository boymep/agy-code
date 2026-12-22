import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const configStore = vi.hoisted(() => ({
  values: {} as Record<string, unknown>,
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
  parseMcpListOutput,
  parsePluginListOutput,
  parseRemoteControlOutput,
  readPermissionsConfig,
  readQueueBehavior,
  removePermissionRule,
  setPermissionFlag,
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
