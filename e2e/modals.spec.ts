import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type {
  ArtifactEntry,
  ChatState,
  ChatToHostMessage,
  McpServer,
  PermissionsConfig,
  PluginEntry,
  QuotaGroup,
  RemoteControlStatus,
} from "../src/types";
import {
  attachErrorGuards,
  clearPosted,
  getPosted,
  mountWebview,
  sendHostMessage,
  type Theme,
} from "./harness";

const SCREEN_DIR = path.join(process.cwd(), ".scratch", "screenshots", "modals");

function makeState(overrides: Partial<ChatState> = {}): ChatState {
  return {
    sessionId: "session-1",
    title: "Modal E2E",
    cwd: "/Users/alice/project",
    messages: [],
    queued: [],
    running: false,
    usage: {
      used: 18_400,
      size: 128_000,
      costAmount: 0.0234,
      costCurrency: "USD",
    },
    configOptions: [
      {
        id: "model",
        name: "Model",
        category: "model",
        currentValue: "gemini-2.5-pro",
        options: [
          {
            value: "gemini-2.5-pro",
            name: "Gemini 2.5 Pro",
            description: "Balanced reasoning",
          },
          {
            value: "claude-sonnet-4",
            name: "Claude Sonnet 4",
            description: "Fast coding model",
          },
        ],
      },
      {
        id: "thought_level",
        name: "Thinking Level",
        category: "thought_level",
        currentValue: "medium",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ],
      },
    ],
    modes: [
      { id: "default", name: "Default", description: "Ask before actions" },
      { id: "accept-edits", name: "Accept edits", description: "Auto edits" },
      { id: "auto", name: "Auto", description: "Full auto" },
      { id: "plan", name: "Plan", description: "Plan only" },
    ],
    currentModeId: "auto",
    commands: [
      { name: "review", description: "Review staged changes" },
      { name: "plan", description: "Create implementation plan", inputHint: "<goal>" },
    ],
    ...overrides,
  };
}

function makePermissions(): PermissionsConfig {
  return {
    allow: ["command(npm test*)"],
    ask: ["command(git push*)"],
    deny: ["command(rm -rf*)"],
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: true,
    settingsPath: "/Users/alice/.gemini/antigravity/settings.json",
  };
}

function makeMcpServers(): McpServer[] {
  return [
    {
      name: "github",
      type: "stdio",
      enabled: true,
      target: "npx -y @modelcontextprotocol/server-github",
    },
    {
      name: "context7",
      type: "http",
      enabled: false,
      target: "https://mcp.context7.com/mcp",
    },
  ];
}

function makePlugins(): PluginEntry[] {
  return [
    {
      name: "acme-tools",
      displayName: "Acme Tools",
      version: "1.4.0",
      description: "Internal workspace helpers",
      enabled: true,
    },
    {
      name: "figma-sync",
      displayName: "Figma Sync",
      version: "0.9.2",
      description: "Inspect design frames",
      enabled: false,
    },
  ];
}

function makeQuota(): QuotaGroup[] {
  const reset = new Date(Date.now() + 2 * 3_600_000).toISOString();
  return [
    {
      name: "Gemini Models",
      buckets: [
        { id: "g-5h", window: "5h", remainingPercent: 82, resetTime: reset },
        { id: "g-7d", window: "weekly", remainingPercent: 34, resetTime: reset },
      ],
    },
    {
      name: "Claude and GPT Models",
      buckets: [
        { id: "c-5h", window: "5h", remainingPercent: 14, resetTime: reset },
        { id: "c-7d", window: "weekly", remainingPercent: 68, resetTime: reset },
      ],
    },
  ];
}

async function setupChat(
  page: Page,
  theme: Theme = "dark",
  width = 1280,
  height = 840,
  overrides: Partial<ChatState> = {}
): Promise<void> {
  await page.setViewportSize({ width, height });
  await mountWebview(page, "chat", theme);
  await sendHostMessage(page, { type: "init", state: makeState(overrides) });
  await clearPosted(page);
}

async function runSlash(page: Page, command: string): Promise<void> {
  const input = page.getByPlaceholder("Ask Agy Code...");
  await input.click();
  await input.fill(command);
  await input.press("Enter");
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const card = document.querySelector(".modal-card")?.getBoundingClientRect();
    return {
      docScroll: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      cardRight: card ? card.right : 0,
      cardLeft: card ? card.left : 0,
    };
  });
  expect(metrics.docScroll).toBeLessThanOrEqual(metrics.innerWidth + 1);
  expect(metrics.cardLeft).toBeGreaterThanOrEqual(0);
  expect(metrics.cardRight).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

async function capture(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SCREEN_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREEN_DIR, name) });
}

test.describe("Built-in slash command modals", () => {
  test("/permissions opens, updates mode/flags/rules, opens settings.json, and restores focus on Escape", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 1280, 840);

    await runSlash(page, "/perm");

    const dialog = page.getByRole("dialog", { name: "Permissions" });
    await expect(dialog).toBeVisible();
    let posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([{ type: "loadModal", kind: "permissions" }]);
    expect(posted.some((m) => m.type === "send")).toBe(false);

    const permissions = makePermissions();
    await sendHostMessage(page, {
      type: "modalData",
      data: { kind: "permissions", permissions },
    });

    await expect(dialog.getByText("command(npm test*)")).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await capture(page, "permissions-dark-1280.png");

    await clearPosted(page);
    await dialog.getByRole("button", { name: "Plan", exact: true }).click();
    await expect(
      dialog.getByRole("button", { name: "Plan", exact: true })
    ).toHaveClass(/active/);

    const nonWsToggle = dialog.getByRole("switch", {
      name: "Allow non-workspace file access",
    });
    const sandboxToggle = dialog.getByRole("switch", {
      name: "Terminal sandbox",
    });
    await expect(nonWsToggle).toHaveAttribute("aria-checked", "false");
    await expect(sandboxToggle).toHaveAttribute("aria-checked", "true");
    await nonWsToggle.click();
    await sandboxToggle.click();
    await expect(nonWsToggle).toHaveAttribute("aria-checked", "true");
    await expect(sandboxToggle).toHaveAttribute("aria-checked", "false");

    await dialog.getByRole("tab", { name: /^Ask/ }).click();
    await expect(dialog.getByText("command(git push*)")).toBeVisible();

    await dialog.getByRole("tab", { name: /^Deny/ }).click();
    await expect(dialog.getByText("command(rm -rf*)")).toBeVisible();

    const ruleInput = dialog.getByLabel("New permission rule");
    await ruleInput.fill("mcp(github/*)");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(ruleInput).toHaveValue("");

    await dialog
      .getByRole("button", { name: "Remove command(rm -rf*)" })
      .click();
    await dialog.getByRole("button", { name: "Open settings.json" }).click();

    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([
      { type: "setMode", modeId: "plan" },
      {
        type: "setPermissionFlag",
        flag: "allowNonWorkspaceAccess",
        value: true,
      },
      {
        type: "setPermissionFlag",
        flag: "enableTerminalSandbox",
        value: false,
      },
      { type: "addPermissionRule", bucket: "deny", rule: "mcp(github/*)" },
      {
        type: "removePermissionRule",
        bucket: "deny",
        rule: "command(rm -rf*)",
      },
      { type: "openFile", path: permissions.settingsPath },
    ]);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByPlaceholder("Ask Agy Code...")).toBeFocused();

    errors.assertClean();
  });

  test("/permissions renders cleanly in light theme at 1280px", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "light", 1280, 840);

    await runSlash(page, "/permissions");
    const dialog = page.getByRole("dialog", { name: "Permissions" });
    await expect(dialog).toBeVisible();

    await sendHostMessage(page, {
      type: "modalData",
      data: { kind: "permissions", permissions: makePermissions() },
    });
    await expect(dialog.getByText("command(npm test*)")).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await capture(page, "permissions-light-1280.png");

    errors.assertClean();
  });

  test("/mcp renders servers, toggles, adds, removes, restarts ACP, and opens config", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 1280, 840);

    await runSlash(page, "/mcp");
    const dialog = page.getByRole("dialog", { name: "MCP Servers" });
    await expect(dialog).toBeVisible();

    let posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([{ type: "loadModal", kind: "mcp" }]);

    const configPath = "/Users/alice/.gemini/antigravity/mcp_config.json";
    await sendHostMessage(page, {
      type: "modalData",
      data: { kind: "mcp", servers: makeMcpServers(), configPath },
    });

    await expect(dialog.getByText("github", { exact: true })).toBeVisible();
    await expect(dialog.getByText("context7", { exact: true })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await capture(page, "mcp-dark-1280.png");

    await clearPosted(page);
    const githubToggle = dialog.getByRole("switch", { name: "Toggle github" });
    await expect(githubToggle).toHaveAttribute("aria-checked", "true");
    await githubToggle.click();
    await expect(githubToggle).toHaveAttribute("aria-checked", "false");

    await dialog.getByRole("button", { name: "+ Add server" }).click();
    await dialog.getByLabel("Name").fill("filesystem");
    await dialog.getByLabel("Command").fill("npx");
    await dialog
      .getByLabel("Args (optional)")
      .fill("-y @modelcontextprotocol/server-filesystem /tmp");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();

    await dialog.getByRole("button", { name: "Remove context7" }).click();
    await dialog.getByRole("button", { name: "Restart ACP" }).click();
    await dialog.getByRole("button", { name: "Open mcp_config.json" }).click();

    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([
      { type: "toggleMcp", name: "github", enabled: false },
      {
        type: "addMcp",
        name: "filesystem",
        transport: "stdio",
        target: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      },
      { type: "removeMcp", name: "context7" },
      { type: "restartServer" },
      { type: "openFile", path: configPath },
    ]);

    errors.assertClean();
  });

  test("/mcp has zero horizontal overflow at 360px", async ({ page }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 360, 760);

    await runSlash(page, "/mcp");
    const dialog = page.getByRole("dialog", { name: "MCP Servers" });
    await expect(dialog).toBeVisible();

    await sendHostMessage(page, {
      type: "modalData",
      data: {
        kind: "mcp",
        servers: makeMcpServers(),
        configPath: "/Users/alice/.gemini/antigravity/mcp_config.json",
      },
    });
    await expect(dialog.getByText("github", { exact: true })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await capture(page, "mcp-dark-360.png");

    errors.assertClean();
  });

  test("/plugins loads installed plugins and toggles enabled state", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 900, 700);

    await runSlash(page, "/plugins");
    const dialog = page.getByRole("dialog", { name: "Plugins" });
    await expect(dialog).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "loadModal", kind: "plugins" },
    ]);

    await sendHostMessage(page, {
      type: "modalData",
      data: { kind: "plugins", plugins: makePlugins() },
    });
    await expect(dialog.getByText("Acme Tools")).toBeVisible();
    await expect(dialog.getByText("Figma Sync")).toBeVisible();

    await clearPosted(page);
    const toggle = dialog.getByRole("switch", { name: "Toggle Figma Sync" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "togglePlugin", name: "figma-sync", enabled: true },
    ]);

    errors.assertClean();
  });

  test("/models and /model open without loadModal, filter models, and update model & thinking level", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 900, 700);

    await runSlash(page, "/models");
    const dialog = page.getByRole("dialog", { name: "Models" });
    await expect(dialog).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([]);

    const search = dialog.getByLabel("Search models");
    await expect(search).toBeFocused();
    await search.fill("claude");
    await expect(dialog.getByText("Claude Sonnet 4")).toBeVisible();
    await expect(dialog.getByText("Gemini 2.5 Pro")).toHaveCount(0);

    await dialog.getByRole("button", { name: /Claude Sonnet 4/ }).click();
    await dialog.getByRole("button", { name: "High", exact: true }).click();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "setConfig", configId: "model", value: "claude-sonnet-4" },
      { type: "setConfig", configId: "thought_level", value: "high" },
    ]);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await clearPosted(page);

    await runSlash(page, "/model");
    await expect(dialog).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([]);

    errors.assertClean();
  });

  test("/usage and /quota display context window, 5h/weekly limits, and refresh", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 900, 700);

    await runSlash(page, "/usage");
    const dialog = page.getByRole("dialog", { name: "Usage & Limits" });
    await expect(dialog).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "loadModal", kind: "usage" },
    ]);
    await expect(dialog).toContainText(/18[,\s\u00a0]400\s*\/\s*128[,\s\u00a0]000\s*tokens/);
    await expect(dialog).toContainText("0.0234 USD");

    await sendHostMessage(page, {
      type: "modalData",
      data: { kind: "usage", groups: makeQuota() },
    });
    await expect(dialog.getByText("Gemini Models")).toBeVisible();
    await expect(dialog.getByText("Claude and GPT Models")).toBeVisible();
    await expect(dialog.locator(".quota-win")).toHaveText([
      "5h",
      "Weekly",
      "5h",
      "Weekly",
    ]);

    await clearPosted(page);
    await dialog.getByRole("button", { name: "Refresh" }).click();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "loadModal", kind: "usage" },
    ]);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await clearPosted(page);

    await runSlash(page, "/quota");
    await expect(dialog).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "loadModal", kind: "usage" },
    ]);

    errors.assertClean();
  });

  test("/settings and /config update settings and open VS Code Settings", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 900, 700);

    await runSlash(page, "/settings");
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect(dialog).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "loadModal", kind: "settings" },
    ]);

    await sendHostMessage(page, {
      type: "modalData",
      data: {
        kind: "settings",
        settings: {
          defaultMode: "auto",
          queueBehavior: "queue",
          notifications: true,
          maskSensitiveData: true,
          useProxy: true,
          proxyEnvPath: "~/.config/agy-code/proxy.env",
          binaryPath: "~/.local/bin/agy",
        },
        settingsPath: "/Users/alice/.gemini/antigravity/settings.json",
        mcpConfigPath: "/Users/alice/.gemini/antigravity/mcp_config.json",
      },
    });

    await expect(dialog.getByText("Message while agent is running")).toBeVisible();
    const queueSection = dialog.locator("section", {
      hasText: "Message while agent is running",
    });
    await expect(queueSection.locator(".pill-group button")).toHaveText([
      "Send immediately",
      "Queue",
    ]);
    const queueBtn = dialog.getByRole("button", { name: "Queue", exact: true });
    const immediateBtn = dialog.getByRole("button", {
      name: "Send immediately",
      exact: true,
    });
    const immediateBox = await immediateBtn.boundingBox();
    const queueBox = await queueBtn.boundingBox();
    expect(immediateBox).not.toBeNull();
    expect(queueBox).not.toBeNull();
    expect(immediateBox!.x).toBeLessThan(queueBox!.x);
    await expect(queueBtn).toHaveClass(/active/);
    await expect(immediateBtn).not.toHaveClass(/active/);

    await clearPosted(page);
    await dialog.getByRole("switch", { name: "Notifications" }).click();
    await dialog
      .getByRole("switch", { name: "Mask sensitive data and PII" })
      .click();
    await dialog.getByRole("button", { name: "Plan", exact: true }).click();
    const bypassBtn = dialog.getByRole("button", {
      name: "Bypass permissions",
      exact: true,
    });
    await expect(bypassBtn).toBeVisible();
    await expect(bypassBtn).toHaveClass(/is-bypass/);
    await bypassBtn.click();
    await immediateBtn.click();
    await expect(immediateBtn).toHaveClass(/active/);
    await expect(queueBtn).not.toHaveClass(/active/);
    await dialog
      .getByRole("button", { name: "Open VS Code Settings" })
      .click();

    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "updateSetting", key: "notifications", value: false },
      { type: "updateSetting", key: "maskSensitiveData", value: false },
      { type: "updateSetting", key: "defaultMode", value: "plan" },
      { type: "updateSetting", key: "defaultMode", value: "bypass" },
      { type: "updateSetting", key: "queueBehavior", value: "interrupt" },
      { type: "openVsCodeSettings" },
    ]);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await clearPosted(page);

    await runSlash(page, "/config");
    await expect(dialog).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "loadModal", kind: "settings" },
    ]);

    errors.assertClean();
  });

  test("/help lists commands and shortcuts and jumps directly to /mcp", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 900, 700);

    await runSlash(page, "/help");
    const helpDialog = page.getByRole("dialog", { name: "Help" });
    await expect(helpDialog).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([]);

    await expect(helpDialog).toContainText("/permissions");
    await expect(helpDialog).toContainText("/mcp");
    await expect(helpDialog).toContainText("/remote");
    await expect(helpDialog).toContainText("Focus / unfocus chat");
    await expect(helpDialog).toContainText("/review");
    await expect(helpDialog).toContainText("/plan");

    await helpDialog.getByRole("button", { name: /\/mcp/ }).click();
    await expect(page.getByRole("dialog", { name: "MCP Servers" })).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "loadModal", kind: "mcp" },
    ]);

    errors.assertClean();
  });

  test("/new and /clear post newSession without sending chat messages", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 900, 700);

    await runSlash(page, "/new");
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "newSession" },
    ]);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await clearPosted(page);
    await runSlash(page, "/clear");
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "newSession" },
    ]);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    errors.assertClean();
  });

  test("modalError displays inline error banner inside the active modal", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 900, 700);

    await runSlash(page, "/mcp");
    const dialog = page.getByRole("dialog", { name: "MCP Servers" });
    await expect(dialog).toBeVisible();

    await sendHostMessage(page, {
      type: "modalError",
      kind: "mcp",
      message: "Failed to read mcp_config.json",
    });

    const alert = dialog.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText("Failed to read mcp_config.json");
    await expect(dialog.getByRole("button", { name: "Refresh" })).toBeEnabled();

    errors.assertClean();
  });

  test("/remote and /remote-control manage remote control lifecycle with zero overflow", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 820, 720);

    await runSlash(page, "/remote");
    const dialog = page.getByRole("dialog", { name: "Remote control" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Checking remote control status…");
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "loadModal", kind: "remote" },
    ]);

    const stopped: RemoteControlStatus = {
      running: false,
      statusText: "Not running",
      dashboardUrl: "https://antigravity.google",
      rawOutput: "Status: stopped\nDaemon: inactive",
    };
    await sendHostMessage(page, {
      type: "modalData",
      data: { kind: "remote", data: stopped },
    });

    await expect(dialog.getByText("Not running", { exact: true })).toBeVisible();
    await expect(dialog.getByText("https://antigravity.google")).toBeVisible();
    const nameInput = dialog.getByLabel("Instance name");
    const sessionToggle = dialog.getByRole("switch", {
      name: "Stop when I log out",
    });
    const startBtn = dialog.getByRole("button", {
      name: "Start remote control",
    });
    await expect(nameInput).toBeVisible();
    await expect(sessionToggle).toBeVisible();
    await expect(sessionToggle).toHaveAttribute("aria-checked", "false");
    await expect(startBtn).toBeEnabled();
    await expect(
      dialog.getByRole("button", { name: "Stop", exact: true })
    ).toHaveCount(0);

    const detailsSummary = dialog.getByText("Details", { exact: true });
    await expect(detailsSummary).toBeVisible();
    await expect(dialog.getByText("Daemon: inactive")).not.toBeVisible();
    await detailsSummary.click();
    await expect(dialog.getByText("Daemon: inactive")).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await clearPosted(page);
    await nameInput.fill("Studio Mac");
    await sessionToggle.click();
    await expect(sessionToggle).toHaveAttribute("aria-checked", "true");
    await startBtn.click();

    await expect(
      dialog.getByRole("button", { name: "Starting…" })
    ).toBeDisabled();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "startRemote", name: "Studio Mac", sessionOnly: true },
    ]);

    const running: RemoteControlStatus = {
      running: true,
      statusText: "Running",
      instanceName: "Studio Mac",
      dashboardUrl: "https://antigravity.google",
      rawOutput: "Status: running\nInstance: Studio Mac",
    };
    await sendHostMessage(page, {
      type: "modalData",
      data: { kind: "remote", data: running },
    });

    await expect(dialog.getByText("Running", { exact: true })).toBeVisible();
    await expect(
      dialog.getByText("Instance: Studio Mac", { exact: true })
    ).toBeVisible();
    const openBtn = dialog.getByRole("button", { name: "Open dashboard" });
    const copyBtn = dialog.getByRole("button", { name: "Copy link" });
    const stopBtn = dialog.getByRole("button", { name: "Stop remote control" });
    await expect(openBtn).toBeVisible();
    await expect(copyBtn).toBeVisible();
    await expect(stopBtn).toBeEnabled();
    await assertNoHorizontalOverflow(page);

    await clearPosted(page);
    await openBtn.click();
    await copyBtn.click();
    await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
    await stopBtn.click();
    await expect(
      dialog.getByRole("button", { name: "Stopping…" })
    ).toBeDisabled();

    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "openUrl", url: "https://antigravity.google" },
      { type: "copyText", text: "https://antigravity.google" },
      { type: "stopRemote" },
    ]);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await clearPosted(page);

    await runSlash(page, "/remote-control");
    await expect(dialog).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "loadModal", kind: "remote" },
    ]);

    await sendHostMessage(page, {
      type: "modalData",
      data: {
        kind: "remote",
        data: {
          running: false,
          statusText: "Not running",
          instanceName: "Studio Mac",
          dashboardUrl: "https://antigravity.google",
          rawOutput: "Service state: unknown",
        },
      },
    });
    const fallbackStopBtn = dialog.getByRole("button", {
      name: "Stop",
      exact: true,
    });
    await expect(fallbackStopBtn).toBeEnabled();
    await page.setViewportSize({ width: 480, height: 720 });
    await assertNoHorizontalOverflow(page);

    await clearPosted(page);
    await fallbackStopBtn.click();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "stopRemote" },
    ]);

    errors.assertClean();
  });

  test("/remote renders cleanly in light theme at 820px and 480px", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "light", 820, 720);

    await runSlash(page, "/remote");
    const dialog = page.getByRole("dialog", { name: "Remote control" });
    await expect(dialog).toBeVisible();

    await sendHostMessage(page, {
      type: "modalData",
      data: {
        kind: "remote",
        data: {
          running: false,
          statusText: "Not running",
          instanceName: "Studio Mac",
          dashboardUrl: "https://antigravity.google",
          rawOutput: "Status: stopped\nURL: https://antigravity.google",
        },
      },
    });
    await expect(
      dialog.getByRole("switch", { name: "Stop when I log out" })
    ).toBeVisible();
    await dialog.getByText("Details", { exact: true }).click();
    await expect(dialog.getByText("Status: stopped")).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 480, height: 720 });
    await assertNoHorizontalOverflow(page);

    await sendHostMessage(page, {
      type: "modalData",
      data: {
        kind: "remote",
        data: {
          running: true,
          statusText: "Running",
          instanceName: "Studio Mac",
          dashboardUrl: "https://antigravity.google",
          rawOutput: "Status: running",
        },
      },
    });
    await expect(dialog.getByText("Instance: Studio Mac")).toBeVisible();
    await assertNoHorizontalOverflow(page);

    errors.assertClean();
  });

  test("/artifact renders empty state and list, opens preview and source, and has no overflow or nested buttons", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await setupChat(page, "dark", 768, 720);

    await runSlash(page, "/artifact");

    const dialog = page.getByRole("dialog", { name: "Artifacts" });
    await expect(dialog).toBeVisible();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "loadModal", kind: "artifact" },
    ]);

    await sendHostMessage(page, {
      type: "modalData",
      data: {
        kind: "artifact",
        sessionId: "session-1",
        dir: "/Users/alice/.gemini/antigravity-cli/brain/session-1",
        items: [],
      },
    });
    await expect(
      dialog.getByText("No artifacts in this session yet")
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    const now = Date.now();
    const items: ArtifactEntry[] = [
      {
        name: "implementation_plan.md",
        title: "Implementation Plan",
        summary: "Detailed rollout steps for the local artifacts command.",
        path: "/Users/alice/.gemini/antigravity-cli/brain/session-1/implementation_plan.md",
        size: 3240,
        mtimeMs: now - 120_000,
      },
      {
        name: "walkthrough.md",
        title: "Walkthrough",
        path: "/Users/alice/.gemini/antigravity-cli/brain/session-1/walkthrough.md",
        size: 840,
        mtimeMs: now - 3_600_000,
      },
    ];
    await sendHostMessage(page, {
      type: "modalData",
      data: {
        kind: "artifact",
        sessionId: "session-1",
        dir: "/Users/alice/.gemini/antigravity-cli/brain/session-1",
        items,
      },
    });

    await expect(dialog.getByText("Implementation Plan")).toBeVisible();
    await expect(dialog.getByText("implementation_plan.md")).toBeVisible();
    await expect(
      dialog.getByText("Detailed rollout steps for the local artifacts command.")
    ).toBeVisible();
    await expect(
      dialog.getByText("Walkthrough", { exact: true })
    ).toBeVisible();
    await expect(
      dialog.getByText("walkthrough.md", { exact: true })
    ).toBeVisible();

    const nestedButtons = await dialog.locator("button button").count();
    expect(nestedButtons).toBe(0);
    await assertNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 360, height: 720 });
    await assertNoHorizontalOverflow(page);

    await clearPosted(page);
    await dialog.getByRole("button", { name: /Implementation Plan/ }).click();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      {
        type: "openArtifact",
        path: items[0].path,
        mode: "preview",
      },
    ]);
    await expect(dialog).toHaveCount(0);

    await page.setViewportSize({ width: 768, height: 720 });
    await runSlash(page, "/artifacts");
    await expect(dialog).toBeVisible();
    await sendHostMessage(page, {
      type: "modalData",
      data: {
        kind: "artifact",
        sessionId: "session-1",
        dir: "/Users/alice/.gemini/antigravity-cli/brain/session-1",
        items,
      },
    });

    await clearPosted(page);
    await dialog.getByRole("button", { name: "Source", exact: true }).first().click();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      {
        type: "openArtifact",
        path: items[0].path,
        mode: "source",
      },
    ]);
    await expect(dialog).toHaveCount(0);

    errors.assertClean();
  });
});
