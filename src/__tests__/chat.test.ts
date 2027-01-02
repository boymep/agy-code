import {
  mkdtemp,
  rm,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

const mocks = vi.hoisted(() => {
  const windowState = { focused: true };
  const envState = { uriScheme: "vscode", appRoot: "" };
  let windowStateListeners: Array<(state: { focused: boolean }) => void> = [];
  let configListeners: Array<
    (event: { affectsConfiguration: (section: string) => boolean }) => void
  > = [];
  let workspaceFolders: Array<{ uri: { fsPath: string } }> = [
    { uri: { fsPath: "/repo" } },
  ];
  let configValues: Record<string, unknown> = {};

  interface MockPanel {
    title: string;
    active: boolean;
    visible: boolean;
    viewColumn: number;
    iconPath: unknown;
    posted: unknown[];
    webview: {
      html: string;
      options: unknown;
      cspSource: string;
      asWebviewUri: (uri: unknown) => { toString: () => string };
      postMessage: (msg: unknown) => Promise<boolean>;
      onDidReceiveMessage: (cb: (msg: unknown) => void) => { dispose: () => void };
    };
    emitMessage: (msg: unknown) => void;
    emitViewState: (next: { active?: boolean; visible?: boolean }) => void;
    reveal: ReturnType<typeof vi.fn>;
    dispose: () => void;
    onDidChangeViewState: (cb: (e: { webviewPanel: MockPanel }) => void) => {
      dispose: () => void;
    };
    onDidDispose: (cb: () => void) => { dispose: () => void };
  }

  let panels: MockPanel[] = [];

  const createPanel = (): MockPanel => {
    let msgListener: ((msg: unknown) => void) | undefined;
    let viewListener: ((e: { webviewPanel: MockPanel }) => void) | undefined;
    let disposeListener: (() => void) | undefined;
    const panel: MockPanel = {
      title: "",
      active: true,
      visible: true,
      viewColumn: 1,
      iconPath: undefined,
      posted: [],
      webview: {
        html: "",
        options: {},
        cspSource: "vscode-resource:",
        asWebviewUri: (uri: unknown) => ({ toString: () => String(uri) }),
        postMessage: async (msg: unknown) => {
          panel.posted.push(msg);
          return true;
        },
        onDidReceiveMessage: (cb) => {
          msgListener = cb;
          return { dispose: () => undefined };
        },
      },
      emitMessage: (msg) => msgListener?.(msg),
      emitViewState: (next) => {
        if (next.active !== undefined) {
          panel.active = next.active;
        }
        if (next.visible !== undefined) {
          panel.visible = next.visible;
        }
        viewListener?.({ webviewPanel: panel });
      },
      reveal: vi.fn(),
      dispose: () => {
        disposeListener?.();
      },
      onDidChangeViewState: (cb) => {
        viewListener = cb;
        return { dispose: () => undefined };
      },
      onDidDispose: (cb) => {
        disposeListener = cb;
        return { dispose: () => undefined };
      },
    };
    panels.push(panel);
    return panel;
  };

  const getRemoteControlStatus = vi.fn(async () => ({
    running: false,
    statusText: "Not running",
    dashboardUrl: "https://antigravity.google",
  }));
  const startRemoteControl = vi.fn(async () => ({
    running: true,
    statusText: "Running",
    dashboardUrl: "https://antigravity.google",
  }));
  const restartRemoteControl = vi.fn(
    async (): Promise<{
      running: boolean;
      statusText: string;
      dashboardUrl: string;
      instanceName?: string;
      rawOutput?: string;
      error?: string;
    }> => ({
      running: true,
      statusText: "Running",
      dashboardUrl: "https://antigravity.google",
    }),
  );
  const stopRemoteControl = vi.fn(async () => ({
    running: false,
    statusText: "Stopped",
    dashboardUrl: "https://antigravity.google",
  }));
  const addPermissionRule = vi.fn(async () => ({
    allow: [],
    ask: [],
    deny: [],
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: false,
    settingsPath: "/tmp/settings.json",
  }));
  const readPermissionsConfig = vi.fn(async () => ({
    allow: [] as string[],
    ask: [] as string[],
    deny: [] as string[],
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: false,
    settingsPath: "/tmp/settings.json",
  }));
  const executeCommand = vi.fn(async () => undefined);
  const openTextDocument = vi.fn(async (uri: { fsPath: string }) => ({
    uri,
  }));
  const showTextDocument = vi.fn(async () => undefined);
  const listSessionArtifacts = vi.fn(async (sessionId: string) => ({
    sessionId,
    dir: `/tmp/brain/${sessionId}`,
    items: [] as Array<{
      name: string;
      title: string;
      summary?: string;
      path: string;
      size: number;
      mtimeMs: number;
    }>,
  }));
  const resolveBrainDir = vi.fn((sessionId: string): string | null =>
    sessionId && !sessionId.startsWith("pending-")
      ? `/tmp/brain/${sessionId}`
      : null,
  );
  const readQueueBehavior = () =>
    configValues.queueBehavior === "queue" ? "queue" : "interrupt";
  const readExtensionSettings = vi.fn(() => ({
    defaultMode:
      typeof configValues.defaultMode === "string"
        ? configValues.defaultMode
        : "auto",
    queueBehavior: readQueueBehavior(),
    notifications:
      configValues.notifications === undefined
        ? true
        : Boolean(configValues.notifications),
    maskSensitiveData: Boolean(configValues.maskSensitiveData),
    useProxy: Boolean(configValues.useProxy),
    proxyEnvPath:
      typeof configValues.proxyEnvPath === "string"
        ? configValues.proxyEnvPath
        : "",
    binaryPath:
      typeof configValues.binaryPath === "string"
        ? configValues.binaryPath
        : "agy",
  }));
  const sendNativeNotification = vi.fn();
  const readEditorNotificationMeta = vi.fn(
    (): { win32AppUserModelId?: string; darwinBundleId?: string } => ({}),
  );
  const readFilePaths: string[] = [];
  const defaultUpdateExtensionSetting = async (
    key: string,
    value: string | boolean,
  ) => {
    configValues[key] = value;
    return readExtensionSettings();
  };
  const updateExtensionSetting = vi.fn(defaultUpdateExtensionSetting);

  return {
    windowState,
    envState,
    get panels() {
      return panels;
    },
    get workspaceFolders() {
      return workspaceFolders;
    },
    setWorkspaceFolders(folders: Array<{ uri: { fsPath: string } }>) {
      workspaceFolders = folders;
    },
    setConfigValue(key: string, value: unknown) {
      configValues[key] = value;
    },
    getConfigValue(key: string, fallback?: unknown) {
      return key in configValues ? configValues[key] : fallback;
    },
    emitWindowFocus(focused: boolean) {
      windowState.focused = focused;
      for (const listener of windowStateListeners) {
        listener({ focused });
      }
    },
    addWindowStateListener(cb: (state: { focused: boolean }) => void) {
      windowStateListeners.push(cb);
      return {
        dispose: () => {
          windowStateListeners = windowStateListeners.filter((fn) => fn !== cb);
        },
      };
    },
    emitConfigChange(section: string) {
      const event = {
        affectsConfiguration: (target: string) =>
          target === section || section.startsWith(`${target}.`),
      };
      for (const listener of configListeners) {
        listener(event);
      }
    },
    addConfigListener(
      cb: (event: { affectsConfiguration: (section: string) => boolean }) => void,
    ) {
      configListeners.push(cb);
      return {
        dispose: () => {
          configListeners = configListeners.filter((fn) => fn !== cb);
        },
      };
    },
    createPanel,
    reset() {
      windowState.focused = true;
      envState.uriScheme = "vscode";
      envState.appRoot = "";
      windowStateListeners = [];
      configListeners = [];
      workspaceFolders = [{ uri: { fsPath: "/repo" } }];
      configValues = {};
      panels = [];
      getRemoteControlStatus.mockReset().mockResolvedValue({
        running: false,
        statusText: "Not running",
        dashboardUrl: "https://antigravity.google",
      });
      startRemoteControl.mockReset().mockResolvedValue({
        running: true,
        statusText: "Running",
        dashboardUrl: "https://antigravity.google",
      });
      restartRemoteControl.mockReset().mockResolvedValue({
        running: true,
        statusText: "Running",
        dashboardUrl: "https://antigravity.google",
      });
      stopRemoteControl.mockReset().mockResolvedValue({
        running: false,
        statusText: "Stopped",
        dashboardUrl: "https://antigravity.google",
      });
      addPermissionRule.mockReset().mockResolvedValue({
        allow: [],
        ask: [],
        deny: [],
        allowNonWorkspaceAccess: false,
        enableTerminalSandbox: false,
        settingsPath: "/tmp/settings.json",
      });
      readPermissionsConfig.mockReset().mockResolvedValue({
        allow: [],
        ask: [],
        deny: [],
        allowNonWorkspaceAccess: false,
        enableTerminalSandbox: false,
        settingsPath: "/tmp/settings.json",
      });
      executeCommand.mockClear();
      openTextDocument.mockReset().mockImplementation(async (uri: { fsPath: string }) => ({
        uri,
      }));
      showTextDocument.mockReset().mockResolvedValue(undefined);
      listSessionArtifacts.mockReset().mockImplementation(async (sessionId: string) => ({
        sessionId,
        dir: `/tmp/brain/${sessionId}`,
        items: [],
      }));
      resolveBrainDir.mockReset().mockImplementation((sessionId: string): string | null =>
        sessionId && !sessionId.startsWith("pending-")
          ? `/tmp/brain/${sessionId}`
          : null,
      );
      readExtensionSettings.mockClear();
      sendNativeNotification.mockClear();
      readEditorNotificationMeta.mockReset().mockReturnValue({});
      readFilePaths.length = 0;
      updateExtensionSetting
        .mockReset()
        .mockImplementation(defaultUpdateExtensionSetting);
    },
    executeCommand,
    openTextDocument,
    showTextDocument,
    listSessionArtifacts,
    resolveBrainDir,
    getRemoteControlStatus,
    startRemoteControl,
    restartRemoteControl,
    stopRemoteControl,
    addPermissionRule,
    readPermissionsConfig,
    readExtensionSettings,
    readQueueBehavior,
    sendNativeNotification,
    readEditorNotificationMeta,
    updateExtensionSetting,
    get readFilePaths() {
      return readFilePaths;
    },
    recordReadFile(filePath: string) {
      readFilePaths.push(filePath);
    },
  };
});

vi.mock("vscode", () => ({
  ViewColumn: { Active: 1 },
  env: {
    get uriScheme() {
      return mocks.envState.uriScheme;
    },
    get appRoot() {
      return mocks.envState.appRoot;
    },
  },
  Uri: {
    joinPath: (base: { fsPath?: string }, ...parts: string[]) => ({
      fsPath: [base?.fsPath ?? "", ...parts].join("/"),
      toString: () => [base?.fsPath ?? "", ...parts].join("/"),
    }),
    file: (p: string) => ({ fsPath: p, toString: () => `file://${p}` }),
    from: (parts: { scheme: string; path: string }) => ({
      toString: () => `${parts.scheme}:${parts.path}`,
    }),
  },
  workspace: {
    get workspaceFolders() {
      return mocks.workspaceFolders;
    },
    openTextDocument: mocks.openTextDocument,
    getConfiguration: () => ({
      get: (key: string, fallback?: unknown) => mocks.getConfigValue(key, fallback),
    }),
    onDidChangeConfiguration: (
      cb: (event: { affectsConfiguration: (section: string) => boolean }) => void,
    ) => mocks.addConfigListener(cb),
  },
  window: {
    get state() {
      return mocks.windowState;
    },
    activeTextEditor: undefined,
    onDidChangeActiveTextEditor: () => ({ dispose: () => undefined }),
    onDidChangeTextEditorSelection: () => ({ dispose: () => undefined }),
    onDidChangeWindowState: (cb: (state: { focused: boolean }) => void) =>
      mocks.addWindowStateListener(cb),
    createWebviewPanel: () => mocks.createPanel(),
    showTextDocument: mocks.showTextDocument,
  },
  commands: {
    executeCommand: mocks.executeCommand,
  },
}));

vi.mock("../panels", async () => {
  const actual =
    await vi.importActual<typeof import("../panels")>("../panels");
  return {
    DEFAULT_MCP_CONFIG_PATH: "/tmp/mcp.json",
    DEFAULT_SETTINGS_PATH: "/tmp/settings.json",
    addMcpServer: vi.fn(),
    addPermissionRule: mocks.addPermissionRule,
    formatSettingUpdateError: actual.formatSettingUpdateError,
    getRemoteControlStatus: mocks.getRemoteControlStatus,
    listMcpServers: vi.fn(),
    listPlugins: vi.fn(),
    listSessionArtifacts: mocks.listSessionArtifacts,
    readExtensionSettings: mocks.readExtensionSettings,
    readPermissionsConfig: mocks.readPermissionsConfig,
    readQueueBehavior: () => mocks.readQueueBehavior(),
    removeMcpServer: vi.fn(),
    removePermissionRule: vi.fn(),
    resolveBrainDir: mocks.resolveBrainDir,
    restartRemoteControl: mocks.restartRemoteControl,
    setPermissionFlag: vi.fn(),
    startRemoteControl: mocks.startRemoteControl,
    stopRemoteControl: mocks.stopRemoteControl,
    toggleMcpServer: vi.fn(),
    togglePlugin: vi.fn(),
    updateExtensionSetting: mocks.updateExtensionSetting,
  };
});

vi.mock("node:fs/promises", async () => {
  const actual =
    await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  return {
    ...actual,
    readFile: ((...args: Parameters<typeof actual.readFile>) => {
      mocks.recordReadFile(String(args[0]));
      return actual.readFile(...args);
    }) as typeof actual.readFile,
  };
});

vi.mock("../notify", async () => {
  const actual =
    await vi.importActual<typeof import("../notify")>("../notify");
  return {
    ...actual,
    readEditorNotificationMeta: mocks.readEditorNotificationMeta,
    sendNativeNotification: mocks.sendNativeNotification,
  };
});

import {
  AcpRpcError,
  type AcpClient,
  type AcpElicitationRequest,
  type AcpPermissionRequest,
  type AcpSessionUpdateEvent,
  type ContentBlock,
  type PermissionOutcome,
} from "../acp";
import { AuthManager } from "../auth";
import {
  ChatController,
  DiffContentProvider,
  INITIAL_MESSAGE_WINDOW,
  OLDER_MESSAGES_PAGE_SIZE,
  OpenTabStore,
  RecoveryStore,
  appendTextPart,
  appendThoughtPart,
  appendToolPart,
  buildWindowedState,
  canQuietRefreshTab,
  findChatWebviewTabs,
  finishActiveThought,
  formatOpenFileError,
  formatSlashNotice,
  formatTokens,
  getRevealLabel,
  openPathExternally,
  messagesDigest,
  parseDroppedUri,
  parseSlashCommand,
  resolveLocalFileTarget,
  resolveLocalImagePath,
  shouldSyncSession,
  type ChatSidebarBridge,
  type OpenTabRecord,
} from "../chat";
import { handleExtensionUri } from "../extension";
import { SessionStore, SidebarProvider } from "../sessions";
import type {
  ChatMessage,
  ChatState,
  ElicitationResult,
  ElicitationSchema,
  PermissionOption,
  SessionSummary,
  TurnUsage,
} from "../types";

describe("parseSlashCommand", () => {
  it("parses leading slash commands and normalizes to lowercase", () => {
    expect(parseSlashCommand("/compact")).toBe("/compact");
    expect(parseSlashCommand("/COMPACT")).toBe("/compact");
    expect(parseSlashCommand("/review staged changes")).toBe("/review");
    expect(parseSlashCommand("  /plan-v2_alpha\nnext line")).toBe(
      "/plan-v2_alpha",
    );
  });

  it("returns undefined for non-commands and file paths", () => {
    expect(parseSlashCommand("hello")).toBeUndefined();
    expect(parseSlashCommand("/Users/alice/file.ts")).toBeUndefined();
    expect(parseSlashCommand("/")).toBeUndefined();
    expect(parseSlashCommand("")).toBeUndefined();
  });
});

describe("formatTokens", () => {
  it("formats raw, thousand, and million token counts", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(512)).toBe("512");
    expect(formatTokens(1_000)).toBe("1K");
    expect(formatTokens(12_300)).toBe("12.3K");
    expect(formatTokens(10_040)).toBe("10K");
    expect(formatTokens(120_500)).toBe("121K");
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(1_500_000)).toBe("1.5M");
  });
});

describe("formatSlashNotice", () => {
  it("formats /compact with token delta", () => {
    expect(
      formatSlashNotice("/compact", {
        usageBefore: 48_000,
        usageAfter: 12_300,
      }),
    ).toEqual({
      text: "Context compacted (48K → 12.3K)",
      tone: "success",
    });
  });

  it("formats /compact without delta when usage did not decrease", () => {
    expect(
      formatSlashNotice("/compact", {
        usageBefore: 12_000,
        usageAfter: 12_000,
      }),
    ).toEqual({
      text: "Context compacted",
      tone: "success",
    });

    expect(
      formatSlashNotice("/compact", {
        usageBefore: 413_000,
        usageAfter: 418_000,
      }),
    ).toEqual({
      text: "Context compacted",
      tone: "success",
    });

    expect(formatSlashNotice("/compact", { usageAfter: 9_500 })).toEqual({
      text: "Context compacted (9.5K)",
      tone: "success",
    });

    expect(formatSlashNotice("/compact", {})).toEqual({
      text: "Context compacted",
      tone: "success",
    });
  });

  it("formats cancelled commands", () => {
    expect(
      formatSlashNotice("/compact", { stopReason: "cancelled" }),
    ).toEqual({
      text: "/compact cancelled",
      tone: "success",
    });
  });

  it("formats other completed slash commands", () => {
    expect(formatSlashNotice("/review", { stopReason: "end_turn" })).toEqual({
      text: "/review completed",
      tone: "success",
    });
  });

  it("formats failed slash commands with error tone", () => {
    expect(
      formatSlashNotice("/compact", { error: "Nothing to compact" }),
    ).toEqual({
      text: "/compact failed: Nothing to compact",
      tone: "error",
    });
  });
});

function makeMemento(): vscode.Memento {
  const data = new Map<string, unknown>();
  return {
    keys: () => Array.from(data.keys()),
    get<T>(key: string, defaultValue?: T): T {
      return (data.has(key) ? data.get(key) : defaultValue) as T;
    },
    update(key: string, value: unknown): Thenable<void> {
      data.set(key, value);
      return Promise.resolve();
    },
  };
}

describe("RecoveryStore", () => {
  it("saves, consumes once, and clears interrupted session state", () => {
    const memento = makeMemento();
    const store = new RecoveryStore(memento);
    const queued = [{ id: "q-1", text: "follow up", attachments: [] }];

    store.save("sess-1", { running: true, queued, updatedAt: 100 });
    queued.push({ id: "q-2", text: "mutated", attachments: [] });

    const first = store.consume("sess-1");
    expect(first).toEqual({
      running: true,
      queued: [{ id: "q-1", text: "follow up", attachments: [] }],
      updatedAt: 100,
    });
    expect(store.consume("sess-1")).toBeUndefined();

    store.save("sess-2", { running: true, queued: [], updatedAt: 200 });
    store.clear("sess-2");
    expect(store.consume("sess-2")).toBeUndefined();
  });

  it("isolates multiple sessions and preserves concurrent writes via fresh reads", () => {
    const memento = makeMemento();
    const storeA = new RecoveryStore(memento);
    const storeB = new RecoveryStore(memento);

    storeA.save("sess-a", { running: true, queued: [], updatedAt: 1 });
    storeB.save("sess-b", {
      running: false,
      queued: [{ id: "q-b", text: "next", attachments: [] }],
      updatedAt: 2,
    });

    expect(storeA.consume("sess-a")?.running).toBe(true);
    expect(storeA.consume("sess-b")).toEqual({
      running: false,
      queued: [{ id: "q-b", text: "next", attachments: [] }],
      updatedAt: 2,
    });
  });

  it("ignores pending session ids and missing storage", () => {
    const memento = makeMemento();
    const store = new RecoveryStore(memento);
    store.save("pending-1", { running: true, queued: [], updatedAt: 1 });
    expect(store.consume("pending-1")).toBeUndefined();

    const emptyStore = new RecoveryStore();
    emptyStore.save("sess-1", { running: true, queued: [], updatedAt: 1 });
    emptyStore.clear("sess-1");
    expect(emptyStore.consume("sess-1")).toBeUndefined();
  });
});

describe("OpenTabStore", () => {
  it("saves and reads fresh cloned records across store instances", () => {
    const memento = makeMemento();
    const storeA = new OpenTabStore(memento);
    const storeB = new OpenTabStore(memento);
    const input: OpenTabRecord[] = [
      {
        sessionId: "sess-1",
        title: "First chat",
        cwd: "/repo",
        viewColumn: 1,
        active: true,
      },
      {
        sessionId: "sess-2",
        title: "Second chat",
        cwd: "/repo",
        viewColumn: 2,
        active: false,
      },
    ];

    storeA.save(input);
    input[0].title = "Mutated input";
    input.push({
      sessionId: "sess-3",
      title: "Extra",
      cwd: "/repo",
      active: false,
    });

    const listed = storeB.list();
    expect(listed).toEqual([
      {
        sessionId: "sess-1",
        title: "First chat",
        cwd: "/repo",
        viewColumn: 1,
        active: true,
      },
      {
        sessionId: "sess-2",
        title: "Second chat",
        cwd: "/repo",
        viewColumn: 2,
        active: false,
      },
    ]);

    listed[0].title = "Mutated output";
    expect(storeA.list()[0].title).toBe("First chat");
  });

  it("filters malformed and pending entries and handles missing storage", () => {
    const memento = makeMemento();
    void memento.update("agyCode.openTabs.v1", [
      null,
      "invalid",
      { sessionId: "", title: "Empty", cwd: "/repo", active: false },
      { sessionId: "   ", title: "Blank", cwd: "/repo", active: false },
      { sessionId: "pending-1", title: "Draft", cwd: "/repo", active: true },
      {
        sessionId: "sess-ok",
        title: 123,
        cwd: undefined,
        viewColumn: "not-a-number",
        active: 1,
      },
    ]);

    const store = new OpenTabStore(memento);
    expect(store.list()).toEqual([
      {
        sessionId: "sess-ok",
        title: "",
        cwd: "",
        viewColumn: undefined,
        active: true,
      },
    ]);

    void memento.update("agyCode.openTabs.v1", "not-an-array");
    expect(store.list()).toEqual([]);

    const emptyStore = new OpenTabStore();
    emptyStore.save([
      { sessionId: "sess-1", title: "A", cwd: "/repo", active: true },
    ]);
    expect(emptyStore.list()).toEqual([]);
  });
});

describe("findChatWebviewTabs", () => {
  it("matches chat webview tabs and ignores editors and other webviews", () => {
    const chatPrefixed: { id: string; input: unknown } = {
      id: "t1",
      input: { viewType: "mainThreadWebview-agyCode.chat" },
    };
    const chatDirect: { id: string; input: unknown } = {
      id: "t2",
      input: { viewType: "agyCode.chat" },
    };
    const sidebarWebview: { id: string; input: unknown } = {
      id: "t3",
      input: { viewType: "mainThreadWebview-agyCode.sessions" },
    };
    const otherWebview: { id: string; input: unknown } = {
      id: "t4",
      input: { viewType: "mainThreadWebview-markdown.preview" },
    };
    const textEditor: { id: string; input: unknown } = {
      id: "t5",
      input: { uri: "file:///repo/src/chat.ts" },
    };
    const nullInput: { id: string; input: unknown } = {
      id: "t6",
      input: null,
    };

    const matched = findChatWebviewTabs([
      { tabs: [textEditor, chatPrefixed, sidebarWebview] },
      { tabs: [otherWebview, chatDirect, nullInput] },
    ]);

    expect(matched).toEqual([chatPrefixed, chatDirect]);
  });
});

describe("resolveLocalImagePath", () => {
  it("resolves POSIX file URIs, decoded chars, tilde, and relative paths", () => {
    expect(
      resolveLocalImagePath(
        "file:///Users/alice/my%20shot.png?v=1#top",
        "/repo",
        "/Users/alice",
        "darwin",
      ),
    ).toBe("/Users/alice/my shot.png");

    expect(
      resolveLocalImagePath(
        "file://localhost/tmp/diagram.svg",
        "/repo",
        "/Users/alice",
        "linux",
      ),
    ).toBe("/tmp/diagram.svg");

    expect(
      resolveLocalImagePath(
        "~/shots/preview.webp#hash",
        "/repo",
        "/Users/alice",
        "darwin",
      ),
    ).toBe("/Users/alice/shots/preview.webp");

    expect(
      resolveLocalImagePath(
        "assets/chart.jpeg?raw=1",
        "/repo",
        "/Users/alice",
        "darwin",
      ),
    ).toBe("/repo/assets/chart.jpeg");
  });

  it("resolves Windows file URIs and drive paths", () => {
    expect(
      resolveLocalImagePath(
        "file:///C:/Users/alice/shot.png",
        "C:\\repo",
        "C:\\Users\\alice",
        "win32",
      ),
    ).toBe("C:\\Users\\alice\\shot.png");

    expect(
      resolveLocalImagePath(
        "file:///C%3A/Users/alice/my%20shot.gif",
        "C:\\repo",
        "C:\\Users\\alice",
        "win32",
      ),
    ).toBe("C:\\Users\\alice\\my shot.gif");

    expect(
      resolveLocalImagePath(
        "C:\\temp\\pic.jpg",
        "C:\\repo",
        "C:\\Users\\alice",
        "win32",
      ),
    ).toBe("C:\\temp\\pic.jpg");
  });

  it("rejects remote schemes, unsafe schemes, and non-image extensions", () => {
    expect(resolveLocalImagePath("https://example.com/a.png", "/repo")).toBeUndefined();
    expect(resolveLocalImagePath("http://example.com/a.png", "/repo")).toBeUndefined();
    expect(
      resolveLocalImagePath("data:image/png;base64,AAAA", "/repo"),
    ).toBeUndefined();
    expect(resolveLocalImagePath("blob:https://example.com/1.png", "/repo")).toBeUndefined();
    expect(resolveLocalImagePath("javascript:alert(1).png", "/repo")).toBeUndefined();
    expect(resolveLocalImagePath("/tmp/notes.txt", "/repo")).toBeUndefined();
    expect(resolveLocalImagePath("file:///tmp/app.ts", "/repo")).toBeUndefined();
    expect(resolveLocalImagePath("", "/repo")).toBeUndefined();
  });
});

describe("resolveLocalFileTarget", () => {
  it("normalizes Windows UNC file URIs and file:drive paths", () => {
    expect(
      resolveLocalFileTarget(
        "file://server/share/doc.txt",
        "C:\\repo",
        "C:\\Users\\alice",
        "win32",
      ),
    ).toEqual({ path: "\\\\server\\share\\doc.txt", line: undefined });

    expect(
      resolveLocalFileTarget(
        "file://server/share/doc.txt#L42",
        "C:\\repo",
        "C:\\Users\\alice",
        "win32",
      ),
    ).toEqual({ path: "\\\\server\\share\\doc.txt", line: 42 });

    expect(
      resolveLocalFileTarget(
        "file:C:\\proj\\a.ts",
        "C:\\repo",
        "C:\\Users\\alice",
        "win32",
      ),
    ).toEqual({ path: "C:\\proj\\a.ts", line: undefined });
  });
});

describe("message part helpers", () => {
  it("tracks thoughts, text, and tools chronologically and coalesces adjacent chunks", () => {
    const msg: ChatMessage = {
      id: "m1",
      role: "assistant",
      text: "",
      timestamp: 1,
    };

    appendThoughtPart(msg, "Plan ");
    appendThoughtPart(msg, "step 1");
    appendToolPart(msg, "tool-1");
    appendTextPart(msg, "First ");
    appendTextPart(msg, "sentence.");
    appendToolPart(msg, "tool-1");
    appendThoughtPart(msg, "More thinking");
    appendToolPart(msg, "tool-2");
    appendTextPart(msg, "Done.");

    expect(msg.parts).toEqual([
      { type: "thought", text: "Plan step 1" },
      { type: "tool", toolCallId: "tool-1" },
      { type: "text", text: "First sentence." },
      { type: "thought", text: "More thinking" },
      { type: "tool", toolCallId: "tool-2" },
      { type: "text", text: "Done." },
    ]);
  });

  it("ignores empty deltas and ids", () => {
    const msg: ChatMessage = {
      id: "m2",
      role: "assistant",
      text: "",
      timestamp: 1,
    };

    appendThoughtPart(msg, "");
    appendTextPart(msg, "");
    appendToolPart(msg, "");

    expect(msg.parts).toBeUndefined();
  });

  it("tracks thought timing when now is provided and freezes duration on transition or finish", () => {
    const msg: ChatMessage = {
      id: "m3",
      role: "assistant",
      text: "",
      timestamp: 1,
    };

    appendThoughtPart(msg, "Step 1 ", 1000);
    appendThoughtPart(msg, "details", 1400);
    expect(msg.parts).toEqual([
      { type: "thought", text: "Step 1 details", startedAt: 1000 },
    ]);

    appendToolPart(msg, "tool-1", 2500);
    expect(msg.parts).toEqual([
      {
        type: "thought",
        text: "Step 1 details",
        startedAt: 1000,
        durationMs: 1500,
      },
      { type: "tool", toolCallId: "tool-1" },
    ]);

    appendThoughtPart(msg, "Step 2", 3000);
    appendTextPart(msg, "Answer", 3750);
    expect(msg.parts?.[2]).toEqual({
      type: "thought",
      text: "Step 2",
      startedAt: 3000,
      durationMs: 750,
    });

    appendThoughtPart(msg, "Step 3", 5000);
    finishActiveThought(msg, 4900); // clock skew clamps to 0
    expect(msg.parts?.[4]).toEqual({
      type: "thought",
      text: "Step 3",
      startedAt: 5000,
      durationMs: 0,
    });

    // Subsequent finishActiveThought does not overwrite an already-frozen durationMs
    finishActiveThought(msg, 9000);
    expect(msg.parts?.[4]).toEqual({
      type: "thought",
      text: "Step 3",
      startedAt: 5000,
      durationMs: 0,
    });
  });

  it("does not freeze an active thought when appendToolPart is called for an existing tool", () => {
    const msg: ChatMessage = {
      id: "m3b",
      role: "assistant",
      text: "",
      timestamp: 1,
    };

    appendToolPart(msg, "tool-1", 1000);
    appendThoughtPart(msg, "Thinking while tool-1 updates", 1500);
    appendToolPart(msg, "tool-1", 2200);

    expect(msg.parts).toEqual([
      { type: "tool", toolCallId: "tool-1" },
      {
        type: "thought",
        text: "Thinking while tool-1 updates",
        startedAt: 1500,
      },
    ]);
  });

  it("starts a new thought part instead of merging into a frozen thought", () => {
    const msg: ChatMessage = {
      id: "m3c",
      role: "assistant",
      text: "",
      timestamp: 1,
    };

    appendThoughtPart(msg, "First thought", 1000);
    finishActiveThought(msg, 1600);
    appendThoughtPart(msg, "Next thought", 2000);

    expect(msg.parts).toEqual([
      {
        type: "thought",
        text: "First thought",
        startedAt: 1000,
        durationMs: 600,
      },
      {
        type: "thought",
        text: "Next thought",
        startedAt: 2000,
      },
    ]);
  });

  it("omits timing fields when now is omitted (replay mode)", () => {
    const msg: ChatMessage = {
      id: "m4",
      role: "assistant",
      text: "",
      timestamp: 1,
    };

    appendThoughtPart(msg, "Replayed thought");
    finishActiveThought(msg, 5000);
    appendTextPart(msg, "Replayed answer", 6000);

    expect(msg.parts).toEqual([
      { type: "thought", text: "Replayed thought" },
      { type: "text", text: "Replayed answer" },
    ]);
  });
});

describe("getRevealLabel", () => {
  it("returns OS-specific folder reveal labels", () => {
    expect(getRevealLabel("darwin")).toBe("Reveal in Finder");
    expect(getRevealLabel("win32")).toBe("Reveal in File Explorer");
    expect(getRevealLabel("linux")).toBe("Open containing folder");
  });
});

describe("formatOpenFileError", () => {
  it("detects binary and unsupported text encoding errors", () => {
    expect(
      formatOpenFileError(
        "/Users/alice/report.pdf",
        new Error(
          "cannot open file:///Users/alice/report.pdf. Detail: File seems to be binary and cannot be opened as text",
        ),
        true,
      ),
    ).toEqual({
      message: 'Cannot open "report.pdf" in VS Code (binary file)',
      canOpenExternal: true,
      canReveal: true,
    });

    expect(
      formatOpenFileError(
        "C:\\Users\\alice\\archive.bin",
        new Error("Unsupported text encoding"),
        false,
      ),
    ).toEqual({
      message: 'Cannot open "archive.bin" in VS Code (binary file)',
      canOpenExternal: false,
      canReveal: false,
    });
  });

  it("detects missing files via exists flag or ENOENT", () => {
    expect(
      formatOpenFileError("/tmp/missing.ts", new Error("not found"), false),
    ).toEqual({
      message: 'File not found: "missing.ts"',
      canOpenExternal: false,
      canReveal: false,
    });

    const enoent = Object.assign(new Error("ENOENT: no such file"), {
      code: "ENOENT",
    });
    expect(formatOpenFileError("/tmp/gone.ts", enoent, true)).toEqual({
      message: 'File not found: "gone.ts"',
      canOpenExternal: false,
      canReveal: false,
    });
  });

  it("strips raw file URI noise from generic open errors", () => {
    expect(
      formatOpenFileError(
        "/Users/alice/my file.txt",
        new Error(
          "cannot open file:///Users/alice/my%20file.txt. Detail: Permission denied",
        ),
        true,
      ),
    ).toEqual({
      message: 'Could not open "my file.txt": Permission denied',
      canOpenExternal: true,
      canReveal: true,
    });
  });
});

describe("parseDroppedUri", () => {
  it("converts POSIX file URIs, encoded UTF-8, and absolute paths", () => {
    expect(
      parseDroppedUri("file:///Users/alice/my%20file.ts?v=1#L2", "darwin"),
    ).toBe("/Users/alice/my file.ts");
    expect(
      parseDroppedUri(
        "file:///Users/alice/%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82.md",
        "darwin",
      ),
    ).toBe("/Users/alice/привет.md");
    expect(parseDroppedUri("file://localhost/tmp/test.txt", "linux")).toBe(
      "/tmp/test.txt",
    );
    expect(parseDroppedUri("/Users/alice/app.ts", "darwin")).toBe(
      "/Users/alice/app.ts",
    );
  });

  it("converts Windows file URIs and drive paths", () => {
    expect(
      parseDroppedUri("file:///e%3A/repo/src/chat.ts", "win32"),
    ).toBe("e:\\repo\\src\\chat.ts");
    expect(parseDroppedUri("/e:/repo/src/chat.ts", "win32")).toBe(
      "e:\\repo\\src\\chat.ts",
    );
    expect(parseDroppedUri("C:\\Users\\alice\\doc.md", "win32")).toBe(
      "C:\\Users\\alice\\doc.md",
    );
  });

  it("ignores web URLs, comments, empty lines, and relative paths", () => {
    expect(parseDroppedUri("https://example.com/a.ts", "darwin")).toBeUndefined();
    expect(parseDroppedUri("http://example.com/a.ts", "darwin")).toBeUndefined();
    expect(parseDroppedUri("# comment", "darwin")).toBeUndefined();
    expect(parseDroppedUri("   ", "darwin")).toBeUndefined();
    expect(parseDroppedUri("src/chat.ts", "darwin")).toBeUndefined();
  });
});

describe("shouldSyncSession", () => {
  it("returns false when timestamps are missing or identical", () => {
    expect(shouldSyncSession(undefined, "2026-05-01T10:00:00Z")).toBe(false);
    expect(shouldSyncSession("2026-05-01T10:00:00Z", undefined)).toBe(false);
    expect(shouldSyncSession("", "2026-05-01T10:00:00Z")).toBe(false);
    expect(shouldSyncSession("2026-05-01T10:00:00Z", "")).toBe(false);
    expect(
      shouldSyncSession("2026-05-01T10:00:00Z", "2026-05-01T10:00:00Z"),
    ).toBe(false);
    expect(
      shouldSyncSession("2026-05-01T11:00:00+01:00", "2026-05-01T10:00:00Z"),
    ).toBe(false);
  });

  it("compares ISO timestamps chronologically", () => {
    expect(
      shouldSyncSession("2026-05-01T09:59:59Z", "2026-05-01T10:00:00Z"),
    ).toBe(false);
    expect(
      shouldSyncSession("2026-05-01T10:00:01Z", "2026-05-01T10:00:00Z"),
    ).toBe(true);
  });

  it("falls back to inequality for non-ISO timestamps", () => {
    expect(shouldSyncSession("opaque-b", "opaque-a")).toBe(true);
    expect(shouldSyncSession("opaque-a", "opaque-a")).toBe(false);
    expect(shouldSyncSession("opaque-b", "2026-05-01T10:00:00Z")).toBe(true);
  });
});

describe("canQuietRefreshTab", () => {
  const baseState: Pick<
    ChatState,
    | "sessionId"
    | "running"
    | "loading"
    | "pendingPermission"
    | "pendingElicitation"
  > = {
    sessionId: "sess-1",
    running: false,
    loading: false,
    pendingPermission: undefined,
    pendingElicitation: undefined,
  };

  it("returns true only for visible idle persisted tabs", () => {
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: true,
        replayMode: false,
        refreshing: false,
        state: baseState,
      }),
    ).toBe(true);
  });

  it("returns false for disposed, hidden, busy, pending, or blocked tabs", () => {
    expect(
      canQuietRefreshTab({
        disposed: true,
        visible: true,
        replayMode: false,
        refreshing: false,
        state: baseState,
      }),
    ).toBe(false);
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: false,
        replayMode: false,
        refreshing: false,
        state: baseState,
      }),
    ).toBe(false);
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: true,
        replayMode: true,
        refreshing: false,
        state: baseState,
      }),
    ).toBe(false);
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: true,
        replayMode: false,
        refreshing: true,
        state: baseState,
      }),
    ).toBe(false);
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: true,
        replayMode: false,
        refreshing: false,
        state: { ...baseState, sessionId: "" },
      }),
    ).toBe(false);
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: true,
        replayMode: false,
        refreshing: false,
        state: { ...baseState, sessionId: "pending-1" },
      }),
    ).toBe(false);
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: true,
        replayMode: false,
        refreshing: false,
        state: { ...baseState, running: true },
      }),
    ).toBe(false);
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: true,
        replayMode: false,
        refreshing: false,
        state: { ...baseState, loading: true },
      }),
    ).toBe(false);
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: true,
        replayMode: false,
        refreshing: false,
        state: {
          ...baseState,
          pendingPermission: {
            requestId: "r1",
            sessionId: "sess-1",
            title: "Run",
            options: [],
          },
        },
      }),
    ).toBe(false);
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: true,
        replayMode: false,
        refreshing: false,
        state: {
          ...baseState,
          pendingElicitation: {
            requestId: "e1",
            sessionId: "sess-1",
            mode: "form",
            message: "Choose",
            requestedSchema: { type: "object", properties: {} },
          },
        },
      }),
    ).toBe(false);
    expect(
      canQuietRefreshTab({
        disposed: false,
        visible: true,
        replayMode: false,
        refreshing: false,
        remoteTurnActive: true,
        state: baseState,
      }),
    ).toBe(false);
  });
});

describe("messagesDigest", () => {
  const makeMsg = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
    id: "m1",
    role: "assistant",
    text: "Hello",
    timestamp: 100,
    ...overrides,
  });

  it("returns identical digest for equivalent content with different ids or timestamps", () => {
    const a = [
      makeMsg({ id: "u1", role: "user", text: "Hi", timestamp: 1 }),
      makeMsg({ id: "a1", role: "assistant", text: "Hello", timestamp: 2 }),
    ];
    const b = [
      makeMsg({ id: "u9", role: "user", text: "Hi", timestamp: 99 }),
      makeMsg({ id: "a9", role: "assistant", text: "Hello", timestamp: 100 }),
    ];
    expect(messagesDigest(a)).toBe(messagesDigest(b));
  });

  it("changes when messages, text, thoughts, tools, parts, or images change", () => {
    const base = [makeMsg({ text: "Hello" })];
    const baseDigest = messagesDigest(base);

    expect(
      messagesDigest([...base, makeMsg({ role: "user", text: "Next" })]),
    ).not.toBe(baseDigest);
    expect(messagesDigest([makeMsg({ text: "Hello!" })])).not.toBe(baseDigest);
    expect(messagesDigest([makeMsg({ text: "World" })])).not.toBe(baseDigest);
    expect(
      messagesDigest([makeMsg({ text: "Hello", thoughts: "Thinking" })]),
    ).not.toBe(baseDigest);
    expect(
      messagesDigest([
        makeMsg({
          text: "Hello",
          tools: [{ id: "t1", title: "Read", status: "completed" }],
        }),
      ]),
    ).not.toBe(baseDigest);
    expect(
      messagesDigest([
        makeMsg({
          text: "Hello",
          parts: [{ type: "text", text: "Hello" }],
        }),
      ]),
    ).not.toBe(baseDigest);
    expect(
      messagesDigest([
        makeMsg({
          text: "Hello",
          images: [{ id: "i1", mimeType: "image/png", data: "abc" }],
        }),
      ]),
    ).not.toBe(baseDigest);
    expect(
      messagesDigest([
        makeMsg({
          text: "Hello",
          answers: [{ question: "Database", answer: "PostgreSQL" }],
        }),
      ]),
    ).not.toBe(baseDigest);
  });
});

describe("SidebarProvider remote sync helpers", () => {
  beforeEach(() => {
    mocks.reset();
  });

  it("applies server sessions without flicker and reads updatedAt from server or local cache", () => {
    const store = new SessionStore(makeMemento());
    const posted: unknown[] = [];
    const sidebar = new SidebarProvider(
      { fsPath: "/ext" } as vscode.Uri,
      {} as AcpClient,
      store,
      {
        openNewSession: vi.fn(),
        openSession: vi.fn(),
        restartServer: vi.fn(),
      },
    );
    sidebar.resolveWebviewView({
      webview: {
        options: {},
        html: "",
        cspSource: "vscode-resource:",
        asWebviewUri: (u: unknown) => ({ toString: () => String(u) }),
        postMessage: async (msg: unknown) => {
          posted.push(msg);
          return true;
        },
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
      },
      onDidDispose: () => ({ dispose: () => undefined }),
    } as unknown as vscode.WebviewView);

    sidebar.upsertSession({
      sessionId: "local-1",
      cwd: "/repo",
      title: "Local draft",
      updatedAt: "2026-05-01T10:00:00Z",
    });
    expect(sidebar.getSessionUpdatedAt("local-1")).toBe("2026-05-01T10:00:00Z");

    posted.length = 0;
    sidebar.applyServerSessions([
      {
        sessionId: "local-1",
        cwd: "/repo",
        title: "Synced from phone",
        updatedAt: "2026-05-01T10:05:00Z",
      },
      {
        sessionId: "phone-2",
        cwd: "/repo",
        title: "New phone chat",
        updatedAt: "2026-05-01T10:06:00Z",
      },
    ]);

    expect(sidebar.getSessionUpdatedAt("local-1")).toBe("2026-05-01T10:05:00Z");
    expect(sidebar.getSessionUpdatedAt("phone-2")).toBe("2026-05-01T10:06:00Z");
    expect(sidebar.getSessionUpdatedAt("missing")).toBeUndefined();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      type: "sessions",
      loading: false,
    });
    const sessionsMsg = posted[0] as { sessions: Array<{ sessionId: string }> };
    expect(sessionsMsg.sessions.map((s) => s.sessionId)).toEqual([
      "phone-2",
      "local-1",
    ]);
  });
});

describe("ChatController remote control auto-sync", () => {
  let updateListener: ((event: AcpSessionUpdateEvent) => void) | undefined;
  let listSessionsMock: ReturnType<typeof vi.fn>;
  let loadSessionMock: ReturnType<typeof vi.fn>;
  let promptMock: ReturnType<typeof vi.fn>;
  let sidebarMock: ChatSidebarBridge & {
    applyServerSessions: ReturnType<typeof vi.fn>;
    getSessionUpdatedAt: ReturnType<typeof vi.fn>;
  };

  const makeController = (): ChatController => {
    updateListener = undefined;
    listSessionsMock = vi.fn(async () => []);
    loadSessionMock = vi.fn(async () => ({
      configOptions: [],
      modes: [],
      currentModeId: "",
    }));
    promptMock = vi.fn(async () => ({ stopReason: "end_turn" }));

    const acp = {
      onUpdate: (cb: (event: AcpSessionUpdateEvent) => void) => {
        updateListener = cb;
        return () => {
          updateListener = undefined;
        };
      },
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      listSessions: listSessionsMock,
      loadSession: loadSessionMock,
      prompt: promptMock,
      setMode: vi.fn(async () => undefined),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    sidebarMock = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => "2026-05-01T10:00:00Z"),
      applyServerSessions: vi.fn(),
    };

    return new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebarMock,
    );
  };

  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not poll when remote control is inactive", async () => {
    const chat = makeController();
    await flushMicrotasks();

    await chat.openExistingSession("sess-1", "Chat", "/repo");
    mocks.panels[0].emitMessage({ type: "ready" });

    await vi.advanceTimersByTimeAsync(36_000);
    mocks.emitWindowFocus(true);
    await flushMicrotasks();

    expect(listSessionsMock).not.toHaveBeenCalled();
    chat.dispose();
  });

  it("starts polling when remote control is active, refreshes changed tabs quietly, and stops on stopRemote", async () => {
    mocks.getRemoteControlStatus.mockResolvedValue({
      running: true,
      statusText: "Running",
      dashboardUrl: "https://antigravity.google",
    });

    const chat = makeController();
    await flushMicrotasks();

    loadSessionMock.mockImplementationOnce(async () => {
      updateListener?.({
        sessionId: "sess-1",
        update: { sessionUpdate: "user_message_chunk", content: "Hello" },
      });
      updateListener?.({
        sessionId: "sess-1",
        update: { sessionUpdate: "agent_message_chunk", content: "Hi" },
      });
      return { configOptions: [], modes: [], currentModeId: "" };
    });

    await chat.openExistingSession("sess-1", "Chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    panel.posted.length = 0;

    listSessionsMock.mockResolvedValueOnce([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:00:00Z",
      },
    ]);
    await vi.advanceTimersByTimeAsync(12_000);
    await flushMicrotasks();

    expect(listSessionsMock).toHaveBeenCalledTimes(1);
    expect(sidebarMock.applyServerSessions).toHaveBeenCalledTimes(1);
    expect(loadSessionMock).toHaveBeenCalledTimes(1);

    listSessionsMock.mockResolvedValueOnce([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:01:00Z",
      },
    ]);
    loadSessionMock.mockImplementationOnce(async () => {
      updateListener?.({
        sessionId: "sess-1",
        update: { sessionUpdate: "user_message_chunk", content: "Hello" },
      });
      updateListener?.({
        sessionId: "sess-1",
        update: { sessionUpdate: "agent_message_chunk", content: "Hi" },
      });
      return { configOptions: [], modes: [], currentModeId: "" };
    });

    await vi.advanceTimersByTimeAsync(12_000);
    await flushMicrotasks();

    expect(loadSessionMock).toHaveBeenCalledTimes(2);
    expect(panel.posted).toEqual([]);

    listSessionsMock.mockResolvedValueOnce([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:02:00Z",
      },
    ]);
    loadSessionMock.mockImplementationOnce(async () => {
      updateListener?.({
        sessionId: "sess-1",
        update: { sessionUpdate: "user_message_chunk", content: "Hello" },
      });
      updateListener?.({
        sessionId: "sess-1",
        update: { sessionUpdate: "agent_message_chunk", content: "Hi" },
      });
      updateListener?.({
        sessionId: "sess-1",
        update: {
          sessionUpdate: "user_message_chunk",
          content: "From phone",
        },
      });
      updateListener?.({
        sessionId: "sess-1",
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: "Checking",
        },
      });
      updateListener?.({
        sessionId: "sess-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "t1",
          title: "Read",
          status: "in_progress",
        },
      });
      updateListener?.({
        sessionId: "sess-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: "Phone reply",
        },
      });
      return { configOptions: [], modes: [], currentModeId: "" };
    });

    await vi.advanceTimersByTimeAsync(12_000);
    await flushMicrotasks();

    expect(panel.posted).toHaveLength(1);
    const postedState = panel.posted[0] as { type: string; state: ChatState };
    expect(postedState.type).toBe("state");
    expect(postedState.state.messages.map((m) => m.text)).toEqual([
      "Hello",
      "Hi",
      "From phone",
      "Phone reply",
    ]);
    expect(postedState.state.messages[3].streaming).toBe(false);
    expect(postedState.state.messages[3].tools?.[0].status).toBe("failed");

    panel.emitMessage({ type: "stopRemote" });
    await flushMicrotasks();
    const callsAfterStop = listSessionsMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(24_000);
    await flushMicrotasks();
    expect(listSessionsMock).toHaveBeenCalledTimes(callsAfterStop);

    chat.dispose();
  });

  it("preempts an in-flight quiet refresh when the user sends a prompt without mixing stale replay", async () => {
    mocks.getRemoteControlStatus.mockResolvedValue({
      running: true,
      statusText: "Running",
      dashboardUrl: "https://antigravity.google",
    });

    const chat = makeController();
    await flushMicrotasks();

    loadSessionMock.mockImplementationOnce(async () => {
      updateListener?.({
        sessionId: "sess-1",
        update: { sessionUpdate: "user_message_chunk", content: "Old" },
      });
      return { configOptions: [], modes: [], currentModeId: "" };
    });

    await chat.openExistingSession("sess-1", "Chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    panel.posted.length = 0;

    let resolveQuietLoad!: () => void;
    loadSessionMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          updateListener?.({
            sessionId: "sess-1",
            update: { sessionUpdate: "user_message_chunk", content: "Old" },
          });
          resolveQuietLoad = () => {
            resolve({ configOptions: [], modes: [], currentModeId: "" });
          };
        }),
    );

    listSessionsMock.mockResolvedValueOnce([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:05:00Z",
      },
    ]);

    mocks.emitWindowFocus(true);
    await flushMicrotasks();

    let resolvePrompt!: () => void;
    promptMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePrompt = () => resolve({ stopReason: "end_turn" });
        }),
    );

    panel.emitMessage({ type: "send", text: "Live prompt", attachments: [] });
    await flushMicrotasks();

    expect(promptMock).toHaveBeenCalledTimes(1);

    resolveQuietLoad();
    await flushMicrotasks();

    updateListener?.({
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: "Live reply" },
    });

    resolvePrompt();
    await flushMicrotasks();

    const streamEvents = panel.posted.filter(
      (m) => (m as { type: string }).type === "streamDelta",
    );
    expect(streamEvents).toHaveLength(1);
    const statePosts = panel.posted.filter(
      (m) => (m as { type: string }).type === "state",
    ) as Array<{ state: ChatState }>;
    const lastState = statePosts.at(-1)?.state;
    expect(lastState?.queued).toEqual([]);
    expect(lastState?.messages.map((m) => m.text)).toEqual([
      "Old",
      "Live prompt",
      "Live reply",
    ]);

    chat.dispose();
  });

  it("discards quiet refresh on dispose, preserves messages on empty/error reload, and avoids overlapping syncs", async () => {
    mocks.getRemoteControlStatus.mockResolvedValue({
      running: true,
      statusText: "Running",
      dashboardUrl: "https://antigravity.google",
    });

    const chat = makeController();
    await flushMicrotasks();

    loadSessionMock.mockImplementationOnce(async () => {
      updateListener?.({
        sessionId: "sess-1",
        update: { sessionUpdate: "user_message_chunk", content: "Keep me" },
      });
      return { configOptions: [], modes: [], currentModeId: "" };
    });

    await chat.openExistingSession("sess-1", "Chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    panel.posted.length = 0;

    let resolveList!: (sessions: SessionSummary[]) => void;
    listSessionsMock.mockImplementationOnce(
      () =>
        new Promise<SessionSummary[]>((resolve) => {
          resolveList = resolve;
        }),
    );

    mocks.emitWindowFocus(true);
    mocks.emitWindowFocus(true);
    await flushMicrotasks();
    expect(listSessionsMock).toHaveBeenCalledTimes(1);

    loadSessionMock.mockResolvedValueOnce({
      configOptions: [],
      modes: [],
      currentModeId: "",
    });
    resolveList([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:05:00Z",
      },
    ]);
    await flushMicrotasks();
    expect(panel.posted).toEqual([]);

    listSessionsMock.mockResolvedValueOnce([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:06:00Z",
      },
    ]);
    loadSessionMock.mockRejectedValueOnce(new Error("transient failure"));
    mocks.emitWindowFocus(true);
    await flushMicrotasks();
    expect(panel.posted).toEqual([]);

    let resolveSlowLoad!: () => void;
    listSessionsMock.mockResolvedValueOnce([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:07:00Z",
      },
    ]);
    loadSessionMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          updateListener?.({
            sessionId: "sess-1",
            update: { sessionUpdate: "user_message_chunk", content: "Late" },
          });
          resolveSlowLoad = () =>
            resolve({ configOptions: [], modes: [], currentModeId: "" });
        }),
    );
    mocks.emitWindowFocus(true);
    await flushMicrotasks();

    panel.dispose();
    resolveSlowLoad();
    await flushMicrotasks();
    expect(panel.posted).toEqual([]);

    chat.dispose();
  });

  it("skips interval polling while window is unfocused and activates via startRemote", async () => {
    const chat = makeController();
    await flushMicrotasks();

    await chat.openExistingSession("sess-1", "Chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });

    panel.emitMessage({ type: "startRemote" });
    await flushMicrotasks();

    mocks.windowState.focused = false;
    await vi.advanceTimersByTimeAsync(24_000);
    await flushMicrotasks();
    expect(listSessionsMock).not.toHaveBeenCalled();

    mocks.emitWindowFocus(true);
    await flushMicrotasks();
    expect(listSessionsMock).toHaveBeenCalledTimes(1);

    chat.dispose();
  });
});

describe("ChatController bypass mode and always-allow rules", () => {
  let updateListener: ((event: AcpSessionUpdateEvent) => void) | undefined;
  let permissionListener: ((req: AcpPermissionRequest) => void) | undefined;
  let newSessionMock: ReturnType<typeof vi.fn>;
  let setModeMock: ReturnType<typeof vi.fn>;
  let promptMock: ReturnType<typeof vi.fn>;

  const defaultModes = [
    { id: "default", name: "Default" },
    { id: "auto", name: "Auto" },
    { id: "plan", name: "Plan" },
  ];

  const defaultConfigOptions = [
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      currentValue: "default",
      options: [
        { value: "default", name: "Default" },
        { value: "auto", name: "Auto" },
        { value: "plan", name: "Plan" },
      ],
    },
  ];

  const makeController = (): ChatController => {
    updateListener = undefined;
    permissionListener = undefined;
    newSessionMock = vi.fn(async () => ({
      sessionId: "sess-1",
      configOptions: defaultConfigOptions,
      modes: defaultModes,
      currentModeId: "default",
    }));
    setModeMock = vi.fn(async () => undefined);
    promptMock = vi.fn(() => new Promise(() => undefined));

    const acp = {
      onUpdate: (cb: (event: AcpSessionUpdateEvent) => void) => {
        updateListener = cb;
        return () => {
          updateListener = undefined;
        };
      },
      onPermission: (cb: (req: AcpPermissionRequest) => void) => {
        permissionListener = cb;
        return () => {
          permissionListener = undefined;
        };
      },
      onElicitation: () => () => undefined,
      newSession: newSessionMock,
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: defaultConfigOptions,
        modes: defaultModes,
        currentModeId: "default",
      })),
      prompt: promptMock,
      setMode: setModeMock,
      setConfigOption: vi.fn(async () => []),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    return new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );
  };

  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    mocks.reset();
  });

  it("auto-approves permission requests in bypass mode and preserves bypass across ACP auto updates", async () => {
    mocks.setConfigValue("defaultMode", "bypass");
    const chat = makeController();
    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    const initMsg = panel.posted.find(
      (m) => (m as { type: string }).type === "init",
    ) as { state: ChatState };
    expect(initMsg.state.currentModeId).toBe("bypass");
    expect(initMsg.state.modes.map((m) => m.id)).toContain("bypass");
    expect(
      initMsg.state.configOptions[0].options.map((o) => o.value),
    ).toContain("bypass");
    expect(initMsg.state.configOptions[0].currentValue).toBe("bypass");
    expect(setModeMock).toHaveBeenCalledWith("sess-1", "auto");

    panel.posted.length = 0;
    updateListener?.({
      sessionId: "sess-1",
      update: { sessionUpdate: "current_mode_update", currentModeId: "auto" },
    });
    updateListener?.({
      sessionId: "sess-1",
      update: {
        sessionUpdate: "config_option_update",
        configOptions: [
          {
            id: "mode",
            name: "Mode",
            category: "mode",
            currentValue: "auto",
            options: [
              { value: "default", name: "Default" },
              { value: "auto", name: "Auto" },
            ],
          },
        ],
      },
    });
    const configUpdates = panel.posted.filter(
      (m) => (m as { type: string }).type === "configUpdated",
    ) as Array<{ currentModeId?: string; configOptions: ChatState["configOptions"] }>;
    expect(configUpdates).toHaveLength(2);
    expect(configUpdates[0].currentModeId).toBe("bypass");
    expect(configUpdates[1].currentModeId).toBe("bypass");
    expect(configUpdates[1].configOptions[0].currentValue).toBe("bypass");
    expect(
      configUpdates[1].configOptions[0].options.map((o) => o.value),
    ).toContain("bypass");

    panel.emitMessage({ type: "send", text: "Navigate", attachments: [] });
    await flushMicrotasks();
    panel.posted.length = 0;

    const outcomes: PermissionOutcome[] = [];
    permissionListener?.({
      requestId: "perm-1",
      sessionId: "sess-1",
      title: "Run mcp_chrome_devtools_navigate_page",
      options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        { optionId: "deny", name: "Reject", kind: "reject_once" },
      ],
      resolve: (outcome) => outcomes.push(outcome),
    });
    await flushMicrotasks();

    expect(outcomes).toEqual([{ outcome: "selected", optionId: "once" }]);
    expect(
      panel.posted.some((m) => (m as { type: string }).type === "permissionRequest"),
    ).toBe(false);

    chat.dispose();
  });

  it("auto-approves an already-pending permission when switching to bypass mode", async () => {
    mocks.setConfigValue("defaultMode", "default");
    const chat = makeController();
    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    panel.emitMessage({ type: "send", text: "Run tool", attachments: [] });
    await flushMicrotasks();

    const outcomes: PermissionOutcome[] = [];
    permissionListener?.({
      requestId: "perm-pending",
      sessionId: "sess-1",
      title: "Run mcp_chrome_devtools_navigate_page",
      options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        { optionId: "deny", name: "Reject", kind: "reject_once" },
      ],
      resolve: (outcome) => outcomes.push(outcome),
    });
    await flushMicrotasks();
    expect(outcomes).toEqual([]);

    panel.posted.length = 0;
    panel.emitMessage({ type: "setMode", modeId: "bypass" });
    await flushMicrotasks();

    expect(outcomes).toEqual([{ outcome: "selected", optionId: "once" }]);
    expect(setModeMock).toHaveBeenCalledWith("sess-1", "auto");
    expect(
      panel.posted.some(
        (m) =>
          (m as { type: string; requestId?: string }).type ===
            "permissionResolved" &&
          (m as { requestId?: string }).requestId === "perm-pending",
      ),
    ).toBe(true);
    const stateMsg = panel.posted.find(
      (m) => (m as { type: string }).type === "state",
    ) as { state: ChatState };
    expect(stateMsg.state.currentModeId).toBe("bypass");
    expect(stateMsg.state.pendingPermission).toBeUndefined();

    chat.dispose();
  });

  it("exposes alwaysAllowRule when allow_always is omitted and saves the rule on resolvePermission", async () => {
    mocks.setConfigValue("defaultMode", "default");
    const chat = makeController();
    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    panel.emitMessage({ type: "send", text: "Open page", attachments: [] });
    await flushMicrotasks();
    panel.posted.length = 0;

    const outcomes: PermissionOutcome[] = [];
    permissionListener?.({
      requestId: "perm-mcp",
      sessionId: "sess-1",
      title: "Run mcp_chrome_devtools_navigate_page",
      options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        { optionId: "deny", name: "Reject", kind: "reject_once" },
      ],
      resolve: (outcome) => outcomes.push(outcome),
    });
    await flushMicrotasks();

    const permMsg = panel.posted.find(
      (m) => (m as { type: string }).type === "permissionRequest",
    ) as { prompt: ChatState["pendingPermission"] };
    expect(permMsg.prompt?.alwaysAllowRule).toEqual({
      scope: "mcp",
      pattern: "mcp_chrome_devtools_navigate_page",
    });

    panel.emitMessage({
      type: "resolvePermission",
      requestId: "perm-mcp",
      alwaysAllow: true,
    });
    await flushMicrotasks();

    expect(mocks.addPermissionRule).toHaveBeenCalledWith(
      "/tmp/settings.json",
      "allow",
      "mcp(mcp_chrome_devtools_navigate_page)",
    );
    expect(outcomes).toEqual([{ outcome: "selected", optionId: "once" }]);

    panel.posted.length = 0;
    permissionListener?.({
      requestId: "perm-native",
      sessionId: "sess-1",
      title: "Run mcp_chrome_devtools_navigate_page",
      options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        { optionId: "always", name: "Always allow", kind: "allow_always" },
      ],
      resolve: () => undefined,
    });
    await flushMicrotasks();

    const nativeMsg = panel.posted.find(
      (m) => (m as { type: string }).type === "permissionRequest",
    ) as { prompt: ChatState["pendingPermission"] };
    expect(nativeMsg.prompt?.alwaysAllowRule).toBeUndefined();

    chat.dispose();
  });
});

describe("ChatController queued messages during loadExistingTab", () => {
  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    mocks.reset();
  });

  it("sends a prompt queued while loadSession is in flight exactly once without duplicating via RecoveryStore", async () => {
    let resolveLoad!: (value: {
      configOptions: ChatState["configOptions"];
      modes: ChatState["modes"];
      currentModeId: string;
    }) => void;
    const loadSessionMock = vi.fn(
      () =>
        new Promise<{
          configOptions: ChatState["configOptions"];
          modes: ChatState["modes"];
          currentModeId: string;
        }>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const promptMock = vi.fn(async () => ({ stopReason: "end_turn" }));

    const acp = {
      onUpdate: () => () => undefined,
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      listSessions: vi.fn(async () => []),
      loadSession: loadSessionMock,
      prompt: promptMock,
      setMode: vi.fn(async () => undefined),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const workspaceState = makeMemento();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
      undefined,
      undefined,
      workspaceState,
    );

    const openPromise = chat.openExistingSession("sess-reload", "Chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Hello while loading", attachments: [] });
    await flushMicrotasks();

    resolveLoad({ configOptions: [], modes: [], currentModeId: "" });
    await openPromise;
    await flushMicrotasks();

    expect(promptMock).toHaveBeenCalledTimes(1);

    const stateSnapshots = panel.posted.filter(
      (m) => {
        const type = (m as { type: string }).type;
        return type === "init" || type === "state";
      },
    ) as Array<{ state: ChatState }>;
    const lastState = stateSnapshots.at(-1)?.state;
    expect(lastState?.queued).toEqual([]);
    const userMessages = lastState?.messages.filter((m) => m.role === "user") ?? [];
    expect(userMessages.map((m) => m.text)).toEqual(["Hello while loading"]);

    chat.dispose();
  });
});

describe("ChatController elicitation answers", () => {
  let updateListener: ((event: AcpSessionUpdateEvent) => void) | undefined;
  let elicitationListener: ((req: AcpElicitationRequest) => void) | undefined;
  let resolvePrompt: (() => void) | undefined;

  const makeController = (): ChatController => {
    updateListener = undefined;
    elicitationListener = undefined;
    resolvePrompt = undefined;

    const acp = {
      onUpdate: (cb: (event: AcpSessionUpdateEvent) => void) => {
        updateListener = cb;
        return () => {
          updateListener = undefined;
        };
      },
      onPermission: () => () => undefined,
      onElicitation: (cb: (req: AcpElicitationRequest) => void) => {
        elicitationListener = cb;
        return () => {
          elicitationListener = undefined;
        };
      },
      newSession: vi.fn(async () => ({
        sessionId: "sess-elicit",
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      prompt: vi.fn(
        () =>
          new Promise<{ stopReason: string }>((resolve) => {
            resolvePrompt = () => resolve({ stopReason: "end_turn" });
          }),
      ),
      setMode: vi.fn(async () => undefined),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    return new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );
  };

  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    mocks.reset();
  });

  it("splits prior assistant message, appends user answer, and starts a new assistant message for subsequent chunks", async () => {
    const chat = makeController();
    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    panel.emitMessage({ type: "send", text: "Set up DB", attachments: [] });
    await flushMicrotasks();

    updateListener?.({
      sessionId: "sess-elicit",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: "Before question",
      },
    });

    const results: ElicitationResult[] = [];
    elicitationListener?.({
      requestId: "elicit-1",
      sessionId: "sess-elicit",
      mode: "form",
      message: "Pick a database",
      requestedSchema: {
        type: "object",
        properties: {
          q0: {
            type: "string",
            title: "Database",
            oneOf: [
              { const: "pg", title: "PostgreSQL" },
              { const: "sqlite", title: "SQLite" },
            ],
          },
        },
        required: ["q0"],
      },
      resolve: (res) => results.push(res),
    });

    panel.posted.length = 0;
    panel.emitMessage({
      type: "resolveElicitation",
      requestId: "elicit-1",
      action: "accept",
      content: { q0: "pg" },
    });
    await flushMicrotasks();

    expect(results).toEqual([{ action: "accept", content: { q0: "pg" } }]);

    const stateAfterAccept = panel.posted.find(
      (m) => (m as { type: string }).type === "state",
    ) as { state: ChatState } | undefined;
    expect(stateAfterAccept).toBeDefined();
    expect(
      stateAfterAccept?.state.messages.map((m) => ({
        role: m.role,
        text: m.text,
        answers: m.answers,
        streaming: m.streaming,
      })),
    ).toEqual([
      { role: "user", text: "Set up DB", answers: undefined, streaming: undefined },
      { role: "assistant", text: "Before question", answers: undefined, streaming: false },
      {
        role: "user",
        text: "Database\nPostgreSQL",
        answers: [{ question: "Database", answer: "PostgreSQL" }],
        streaming: undefined,
      },
    ]);

    const firstAssistantId = stateAfterAccept?.state.messages[1].id;

    updateListener?.({
      sessionId: "sess-elicit",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: "Using PostgreSQL now.",
      },
    });

    const streamDelta = panel.posted.find(
      (m) => (m as { type: string }).type === "streamDelta",
    ) as { messageId: string; delta: string } | undefined;
    expect(streamDelta?.delta).toBe("Using PostgreSQL now.");
    expect(streamDelta?.messageId).not.toBe(firstAssistantId);

    resolvePrompt?.();
    await flushMicrotasks();

    const turnDone = panel.posted.find(
      (m) => (m as { type: string }).type === "turnDone",
    ) as { messageId?: string } | undefined;
    expect(turnDone?.messageId).toBe(streamDelta?.messageId);

    expect(
      stateAfterAccept?.state.messages.map((m) => ({
        role: m.role,
        text: m.text,
        streaming: m.streaming,
      })),
    ).toEqual([
      { role: "user", text: "Set up DB", streaming: undefined },
      { role: "assistant", text: "Before question", streaming: false },
      { role: "user", text: "Database\nPostgreSQL", streaming: undefined },
      { role: "assistant", text: "Using PostgreSQL now.", streaming: false },
    ]);

    chat.dispose();
  });

  it("removes empty prior assistant placeholder on accept and skips user message on decline", async () => {
    const chat = makeController();
    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    panel.emitMessage({ type: "send", text: "Start", attachments: [] });
    await flushMicrotasks();

    const results: ElicitationResult[] = [];
    elicitationListener?.({
      requestId: "elicit-empty",
      sessionId: "sess-elicit",
      mode: "form",
      message: "Confirm",
      requestedSchema: {
        type: "object",
        properties: {
          q0: { type: "boolean", title: "Proceed" },
        },
      },
      resolve: (res) => results.push(res),
    });

    panel.posted.length = 0;
    panel.emitMessage({
      type: "resolveElicitation",
      requestId: "elicit-empty",
      action: "accept",
      content: { q0: true },
    });
    await flushMicrotasks();

    const stateAfterAccept = panel.posted.find(
      (m) => (m as { type: string }).type === "state",
    ) as { state: ChatState } | undefined;
    expect(
      stateAfterAccept?.state.messages.map((m) => ({
        role: m.role,
        text: m.text,
        answers: m.answers,
      })),
    ).toEqual([
      { role: "user", text: "Start", answers: undefined },
      {
        role: "user",
        text: "Proceed\nYes",
        answers: [{ question: "Proceed", answer: "Yes" }],
      },
    ]);

    elicitationListener?.({
      requestId: "elicit-decline",
      sessionId: "sess-elicit",
      mode: "form",
      message: "Optional",
      requestedSchema: {
        type: "object",
        properties: { q0: { type: "string", title: "Note" } },
      },
      resolve: (res) => results.push(res),
    });

    panel.posted.length = 0;
    panel.emitMessage({
      type: "resolveElicitation",
      requestId: "elicit-decline",
      action: "decline",
    });
    await flushMicrotasks();

    expect(results).toEqual([
      { action: "accept", content: { q0: true } },
      { action: "decline" },
    ]);
    expect(
      panel.posted.some((m) => (m as { type: string }).type === "state"),
    ).toBe(false);

    chat.dispose();
  });
});

describe("ChatController sendQueuedNow and pending-session recovery", () => {
  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    mocks.reset();
  });

  it("steers an active turn without cancelling and immediately sends the chosen queued prompt", async () => {
    mocks.setConfigValue("queueBehavior", "queue");
    let resolveFirst!: (res: { stopReason: string }) => void;
    let resolveSecond!: (res: { stopReason: string }) => void;
    const promptMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ stopReason: string }>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ stopReason: string }>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const cancelMock = vi.fn();

    const acp = {
      onUpdate: () => () => undefined,
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      newSession: vi.fn(async () => ({
        sessionId: "sess-q",
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      prompt: promptMock,
      setMode: vi.fn(async () => undefined),
      cancel: cancelMock,
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    panel.emitMessage({ type: "send", text: "First turn", attachments: [] });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Queued A", attachments: [] });
    panel.emitMessage({ type: "send", text: "Queued B", attachments: [] });
    await flushMicrotasks();

    const statesBefore = panel.posted.filter(
      (m) => (m as { type: string }).type === "state",
    ) as Array<{ state: ChatState }>;
    const queued = statesBefore.at(-1)!.state.queued;
    expect(queued.map((q) => q.text)).toEqual(["Queued A", "Queued B"]);

    panel.emitMessage({ type: "sendQueuedNow", id: queued[1].id });
    await flushMicrotasks();

    expect(cancelMock).not.toHaveBeenCalled();
    expect(promptMock).toHaveBeenCalledTimes(2);
    expect(promptMock.mock.calls[1]).toEqual([
      "sess-q",
      [{ type: "text", text: "Queued B" }],
    ]);

    resolveFirst({ stopReason: "end_turn" });
    await flushMicrotasks();

    const statesAfter = panel.posted.filter(
      (m) => (m as { type: string }).type === "state",
    ) as Array<{ state: ChatState }>;
    const latest = statesAfter.at(-1)!.state;
    expect(latest.queued.map((q) => q.text)).toEqual(["Queued A"]);
    expect(latest.messages.some((m) => m.text === "Generation stopped")).toBe(
      false,
    );

    resolveSecond({ stopReason: "end_turn" });
    await flushMicrotasks();
    chat.dispose();
  });

  it("sends a queued prompt immediately when the tab is idle", async () => {
    const promptMock = vi.fn(async () => ({ stopReason: "end_turn" }));
    const cancelMock = vi.fn();

    const acp = {
      onUpdate: () => () => undefined,
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      prompt: promptMock,
      setMode: vi.fn(async () => undefined),
      cancel: cancelMock,
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const workspaceState = makeMemento();
    const recovery = new RecoveryStore(workspaceState);
    recovery.save("sess-idle", {
      running: true,
      queued: [{ id: "q-idle", text: "Run now", attachments: [] }],
      updatedAt: 1,
    });

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
      undefined,
      undefined,
      workspaceState,
    );

    await chat.openExistingSession("sess-idle", "Chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    expect(promptMock).not.toHaveBeenCalled();

    panel.emitMessage({ type: "sendQueuedNow", id: "q-idle" });
    await flushMicrotasks();

    expect(cancelMock).not.toHaveBeenCalled();
    expect(promptMock).toHaveBeenCalledTimes(1);
    expect(promptMock.mock.calls[0]).toEqual([
      "sess-idle",
      [{ type: "text", text: "Run now" }],
    ]);

    const states = panel.posted.filter(
      (m) => (m as { type: string }).type === "state",
    ) as Array<{ state: ChatState }>;
    expect(states.at(-1)!.state.queued).toEqual([]);

    chat.dispose();
  });

  it("retries initNewTab on send after a previous newSession failure", async () => {
    const newSessionMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("ACP startup failed"))
      .mockResolvedValueOnce({
        sessionId: "sess-recovered",
        configOptions: [],
        modes: [],
        currentModeId: "",
      });
    const promptMock = vi.fn(async () => ({ stopReason: "end_turn" }));

    const acp = {
      onUpdate: () => () => undefined,
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      newSession: newSessionMock,
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      prompt: promptMock,
      setMode: vi.fn(async () => undefined),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    expect(newSessionMock).toHaveBeenCalledTimes(1);
    const initSnapshot = panel.posted.find(
      (m) => (m as { type: string }).type === "init",
    ) as { state: ChatState };
    expect(initSnapshot.state.sessionId.startsWith("pending-")).toBe(true);
    expect(initSnapshot.state.error).toBe("ACP startup failed");

    panel.emitMessage({ type: "send", text: "Retry please", attachments: [] });
    await flushMicrotasks();

    expect(newSessionMock).toHaveBeenCalledTimes(2);
    expect(promptMock).toHaveBeenCalledTimes(1);
    expect(promptMock.mock.calls[0]).toEqual([
      "sess-recovered",
      [{ type: "text", text: "Retry please" }],
    ]);

    const stateSnapshots = panel.posted.filter((m) => {
      const type = (m as { type: string }).type;
      return type === "init" || type === "state";
    }) as Array<{ state: ChatState }>;
    const lastState = stateSnapshots.at(-1)!.state;
    expect(lastState.sessionId).toBe("sess-recovered");
    expect(lastState.error).toBeUndefined();
    expect(lastState.queued).toEqual([]);

    chat.dispose();
  });
});

describe("ChatController queueBehavior setting", () => {
  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    mocks.reset();
  });

  const makeHarness = () => {
    let resolveFirst!: (res: { stopReason: string }) => void;
    let resolveSecond!: (res: { stopReason: string }) => void;
    const promptMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ stopReason: string }>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ stopReason: string }>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const cancelMock = vi.fn();

    let sessionCounter = 0;
    const acp = {
      onUpdate: () => () => undefined,
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      newSession: vi.fn(async () => ({
        sessionId: `sess-qb-${++sessionCounter}`,
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      prompt: promptMock,
      setMode: vi.fn(async () => undefined),
      cancel: cancelMock,
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    return {
      chat,
      promptMock,
      cancelMock,
      resolveFirst: (res = { stopReason: "end_turn" }) => resolveFirst(res),
      resolveSecond: (res = { stopReason: "end_turn" }) => resolveSecond(res),
    };
  };

  it("defaults to interrupt and steers immediately when queueBehavior is unset", async () => {
    const { chat, promptMock, cancelMock, resolveFirst, resolveSecond } =
      makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    const initMsg = panel.posted.find(
      (m) => (m as { type: string }).type === "init",
    ) as { state: ChatState };
    expect(initMsg.state.queueBehavior).toBe("interrupt");

    panel.emitMessage({ type: "send", text: "First turn", attachments: [] });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Steer default", attachments: [] });
    await flushMicrotasks();

    expect(cancelMock).not.toHaveBeenCalled();
    expect(promptMock).toHaveBeenCalledTimes(2);
    expect(promptMock.mock.calls[1]).toEqual([
      "sess-qb-1",
      [{ type: "text", text: "Steer default" }],
    ]);

    resolveFirst({ stopReason: "end_turn" });
    await flushMicrotasks();
    resolveSecond();
    await flushMicrotasks();
    chat.dispose();
  });

  it("queues follow-up messages when running and queueBehavior is queue", async () => {
    mocks.setConfigValue("queueBehavior", "queue");
    const { chat, promptMock, cancelMock, resolveFirst, resolveSecond } =
      makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    const initMsg = panel.posted.find(
      (m) => (m as { type: string }).type === "init",
    ) as { state: ChatState };
    expect(initMsg.state.queueBehavior).toBe("queue");

    panel.emitMessage({ type: "send", text: "First turn", attachments: [] });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Follow up", attachments: [] });
    await flushMicrotasks();

    expect(cancelMock).not.toHaveBeenCalled();
    expect(promptMock).toHaveBeenCalledTimes(1);

    const states = panel.posted.filter(
      (m) => (m as { type: string }).type === "state",
    ) as Array<{ state: ChatState }>;
    expect(states.at(-1)!.state.queued.map((q) => q.text)).toEqual([
      "Follow up",
    ]);

    resolveFirst();
    await flushMicrotasks();
    resolveSecond();
    await flushMicrotasks();
    chat.dispose();
  });

  it("steers active turn without cancelling when running and queueBehavior is interrupt", async () => {
    mocks.setConfigValue("queueBehavior", "interrupt");
    const { chat, promptMock, cancelMock, resolveFirst, resolveSecond } =
      makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    const initMsg = panel.posted.find(
      (m) => (m as { type: string }).type === "init",
    ) as { state: ChatState };
    expect(initMsg.state.queueBehavior).toBe("interrupt");

    panel.emitMessage({ type: "send", text: "First turn", attachments: [] });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Interrupt now", attachments: [] });
    await flushMicrotasks();

    expect(cancelMock).not.toHaveBeenCalled();
    expect(promptMock).toHaveBeenCalledTimes(2);
    expect(promptMock.mock.calls[1]).toEqual([
      "sess-qb-1",
      [{ type: "text", text: "Interrupt now" }],
    ]);

    resolveFirst({ stopReason: "end_turn" });
    await flushMicrotasks();

    const states = panel.posted.filter(
      (m) => (m as { type: string }).type === "state",
    ) as Array<{ state: ChatState }>;
    const latest = states.at(-1)!.state;
    expect(latest.queued).toEqual([]);
    expect(latest.messages.some((m) => m.text === "Generation stopped")).toBe(
      false,
    );

    resolveSecond();
    await flushMicrotasks();
    chat.dispose();
  });

  it("updates queueBehavior across open tabs on configuration change and updateSetting", async () => {
    mocks.setConfigValue("queueBehavior", "queue");
    const { chat } = makeHarness();

    await chat.openNewSession();
    await chat.openNewSession();
    const [panelA, panelB] = mocks.panels;
    panelA.emitMessage({ type: "ready" });
    panelB.emitMessage({ type: "ready" });
    await flushMicrotasks();
    panelA.posted.length = 0;
    panelB.posted.length = 0;

    panelA.emitMessage({
      type: "updateSetting",
      key: "queueBehavior",
      value: "interrupt",
    });
    await flushMicrotasks();

    const stateA = panelA.posted.find(
      (m) => (m as { type: string }).type === "state",
    ) as { state: ChatState } | undefined;
    const stateB = panelB.posted.find(
      (m) => (m as { type: string }).type === "state",
    ) as { state: ChatState } | undefined;
    expect(stateA?.state.queueBehavior).toBe("interrupt");
    expect(stateB?.state.queueBehavior).toBe("interrupt");

    panelA.posted.length = 0;
    panelB.posted.length = 0;
    mocks.setConfigValue("queueBehavior", "queue");
    mocks.emitConfigChange("agyCode.queueBehavior");

    const nextA = panelA.posted.find(
      (m) => (m as { type: string }).type === "state",
    ) as { state: ChatState } | undefined;
    const nextB = panelB.posted.find(
      (m) => (m as { type: string }).type === "state",
    ) as { state: ChatState } | undefined;
    expect(nextA?.state.queueBehavior).toBe("queue");
    expect(nextB?.state.queueBehavior).toBe("queue");

    chat.dispose();
  });

  it("rolls back settings modalData and posts reloadWindow modalError when updateSetting fails with unregistered config", async () => {
    mocks.setConfigValue("queueBehavior", "queue");
    mocks.updateExtensionSetting.mockRejectedValueOnce(
      new Error(
        "Unable to write to User Settings because agyCode.queueBehavior is not a registered configuration.",
      ),
    );
    const { chat } = makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();
    panel.posted.length = 0;

    panel.emitMessage({
      type: "updateSetting",
      key: "queueBehavior",
      value: "interrupt",
    });
    await flushMicrotasks();

    expect(panel.posted).toEqual([
      {
        type: "modalData",
        data: {
          kind: "settings",
          settings: {
            defaultMode: "auto",
            queueBehavior: "queue",
            notifications: true,
            maskSensitiveData: false,
            useProxy: false,
            proxyEnvPath: "",
            binaryPath: "agy",
          },
          settingsPath: "/tmp/settings.json",
          mcpConfigPath: "/tmp/mcp.json",
        },
      },
      {
        type: "modalError",
        kind: "settings",
        message:
          "Reload the VS Code window to register this setting after updating Agy Code.",
        action: "reloadWindow",
      },
    ]);

    panel.emitMessage({ type: "reloadWindow" });
    await flushMicrotasks();
    expect(mocks.executeCommand).toHaveBeenCalledWith(
      "workbench.action.reloadWindow",
    );

    chat.dispose();
  });
});

interface SimTurn {
  id: number;
  sessionId: string;
  blocks: ContentBlock[];
  resolve: (res: { stopReason: string }) => void;
  reject: (err: Error) => void;
  settled: boolean;
  stopReason?: string;
}

interface SimSession {
  active?: SimTurn;
  cancelling?: SimTurn;
  pendingPermissions: Set<string>;
  pendingElicitations: Set<string>;
}

function createStatefulAcpMock() {
  const updateListeners = new Set<(event: AcpSessionUpdateEvent) => void>();
  const permissionListeners = new Set<(req: AcpPermissionRequest) => void>();
  const elicitationListeners = new Set<(req: AcpElicitationRequest) => void>();
  const sessions = new Map<string, SimSession>();
  const turns: SimTurn[] = [];
  let sessionSeq = 0;
  let turnSeq = 0;

  const ensureSession = (sessionId: string): SimSession => {
    let sess = sessions.get(sessionId);
    if (!sess) {
      sess = {
        pendingPermissions: new Set(),
        pendingElicitations: new Set(),
      };
      sessions.set(sessionId, sess);
    }
    return sess;
  };

  const promptMock = vi.fn(
    (sessionId: string, blocks: ContentBlock[]): Promise<{ stopReason: string }> => {
      const sess = ensureSession(sessionId);
      if (sess.cancelling && !sess.cancelling.settled) {
        return Promise.reject(
          new Error(
            `Can't add this prompt to session ${sessionId}: the running prompt is being cancelled; wait for it to finish, then send this prompt again (code -32603)`,
          ),
        );
      }
      if (
        sess.active &&
        !sess.active.settled &&
        (sess.pendingPermissions.size > 0 || sess.pendingElicitations.size > 0)
      ) {
        return Promise.reject(
          new Error(
            `Can't add this prompt to session ${sessionId}: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again (code -32603)`,
          ),
        );
      }
      if (sess.active && !sess.active.settled) {
        const previous = sess.active;
        previous.settled = true;
        previous.stopReason = "end_turn";
        previous.resolve({ stopReason: "end_turn" });
      }
      return new Promise<{ stopReason: string }>((resolve, reject) => {
        const turn: SimTurn = {
          id: ++turnSeq,
          sessionId,
          blocks,
          resolve,
          reject,
          settled: false,
        };
        sess.active = turn;
        turns.push(turn);
      });
    },
  );

  const cancelMock = vi.fn((sessionId: string) => {
    const sess = ensureSession(sessionId);
    if (sess.active && !sess.active.settled) {
      sess.cancelling = sess.active;
      sess.active = undefined;
    }
  });

  const setModeMock = vi.fn(async () => undefined);
  const setConfigOptionMock = vi.fn(async () => []);

  const acp = {
    onUpdate: (listener: (event: AcpSessionUpdateEvent) => void) => {
      updateListeners.add(listener);
      return () => updateListeners.delete(listener);
    },
    onPermission: (listener: (req: AcpPermissionRequest) => void) => {
      permissionListeners.add(listener);
      return () => permissionListeners.delete(listener);
    },
    onElicitation: (listener: (req: AcpElicitationRequest) => void) => {
      elicitationListeners.add(listener);
      return () => elicitationListeners.delete(listener);
    },
    newSession: vi.fn(async () => ({
      sessionId: `sim-sess-${++sessionSeq}`,
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "gemini-2.5-pro",
          options: [
            { value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
            { value: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
          ],
        },
      ],
      modes: [
        { id: "default", name: "Default" },
        { id: "auto", name: "Auto" },
      ],
      currentModeId: "auto",
    })),
    listSessions: vi.fn(async () => []),
    loadSession: vi.fn(async () => ({
      configOptions: [],
      modes: [],
      currentModeId: "",
    })),
    prompt: promptMock,
    setMode: setModeMock,
    setConfigOption: setConfigOptionMock,
    cancel: cancelMock,
  } as unknown as AcpClient;

  return {
    acp,
    turns,
    promptMock,
    cancelMock,
    setModeMock,
    setConfigOptionMock,
    emitUpdate(sessionId: string, update: Record<string, unknown>) {
      for (const listener of updateListeners) {
        listener({ sessionId, update });
      }
    },
    requestPermission(
      sessionId: string,
      requestId: string,
      title: string,
      options: PermissionOption[] = [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject_once", name: "Deny", kind: "reject_once" },
      ],
      detail?: string,
    ): Promise<PermissionOutcome> {
      const sess = ensureSession(sessionId);
      sess.pendingPermissions.add(requestId);
      return new Promise<PermissionOutcome>((resolve) => {
        const req: AcpPermissionRequest = {
          requestId,
          sessionId,
          title,
          detail,
          options,
          resolve: (outcome) => {
            sess.pendingPermissions.delete(requestId);
            resolve(outcome);
          },
        };
        for (const listener of permissionListeners) {
          listener(req);
        }
      });
    },
    requestElicitation(
      sessionId: string,
      requestId: string,
      message: string,
      requestedSchema: ElicitationSchema = {
        type: "object",
        properties: {
          q0: {
            type: "string",
            title: "Choose?",
            oneOf: [{ const: "yes", title: "Yes" }],
          },
        },
        required: ["q0"],
      },
    ): Promise<ElicitationResult> {
      const sess = ensureSession(sessionId);
      sess.pendingElicitations.add(requestId);
      return new Promise<ElicitationResult>((resolve) => {
        const req: AcpElicitationRequest = {
          requestId,
          sessionId,
          mode: "form",
          message,
          requestedSchema,
          resolve: (result) => {
            sess.pendingElicitations.delete(requestId);
            resolve(result);
          },
        };
        for (const listener of elicitationListeners) {
          listener(req);
        }
      });
    },
    settleActive(sessionId: string, stopReason = "end_turn") {
      const sess = ensureSession(sessionId);
      const active = sess.active;
      if (!active || active.settled) {
        return;
      }
      active.settled = true;
      active.stopReason = stopReason;
      sess.active = undefined;
      active.resolve({ stopReason });
    },
    rejectActive(sessionId: string, err: Error) {
      const sess = ensureSession(sessionId);
      const active = sess.active;
      if (!active || active.settled) {
        return;
      }
      active.settled = true;
      sess.active = undefined;
      active.reject(err);
    },
    settleCancel(sessionId: string, stopReason = "cancelled") {
      const sess = ensureSession(sessionId);
      const cancelling = sess.cancelling;
      if (!cancelling || cancelling.settled) {
        return;
      }
      cancelling.settled = true;
      cancelling.stopReason = stopReason;
      sess.cancelling = undefined;
      cancelling.resolve({ stopReason });
    },
  };
}

describe("ChatController ACP protocol, steering, cancel-and-await, permissions, and queue invariants", () => {
  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 12; i += 1) {
      await Promise.resolve();
    }
  };

  const makeSidebar = (): ChatSidebarBridge => ({
    upsertSession: vi.fn(),
    markDraft: vi.fn(),
    discardSession: vi.fn(),
    updateSessionTitle: vi.fn(),
    touchSession: vi.fn(),
    setActiveSession: vi.fn(),
    setRunning: vi.fn(),
    getCustomTitle: vi.fn(() => undefined),
    getSessionUpdatedAt: vi.fn(() => undefined),
    applyServerSessions: vi.fn(),
  });

  const latestState = (posted: unknown[]): ChatState => {
    const states = posted.filter((m) => {
      const type = (m as { type: string }).type;
      return type === "state" || type === "init";
    }) as Array<{ state: ChatState }>;
    return states.at(-1)!.state;
  };

  beforeEach(() => {
    mocks.reset();
  });

  it("steers a normal running turn under queueBehavior interrupt without session/cancel", async () => {
    mocks.setConfigValue("queueBehavior", "interrupt");
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "Part 1",
    });

    panel.emitMessage({ type: "send", text: "Steer 2", attachments: [] });
    await flushMicrotasks();

    expect(sim.cancelMock).not.toHaveBeenCalled();
    expect(sim.promptMock).toHaveBeenCalledTimes(2);
    expect(sim.turns[0].settled).toBe(true);
    expect(sim.turns[0].stopReason).toBe("end_turn");

    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "Steered reply",
    });
    sim.settleActive("sim-sess-1");
    await flushMicrotasks();

    const errors = panel.posted.filter(
      (m) => (m as { type: string }).type === "error",
    );
    expect(errors).toEqual([]);
    const state = latestState(panel.posted);
    expect(state.running).toBe(false);
    expect(state.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "Turn 1"],
      ["assistant", "Part 1"],
      ["user", "Steer 2"],
      ["assistant", "Steered reply"],
    ]);
    chat.dispose();
  });

  it("steers a normal running turn on Send now without session/cancel", async () => {
    mocks.setConfigValue("queueBehavior", "queue");
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();
    panel.emitMessage({
      type: "send",
      text: "Queued 1",
      attachments: [],
      clientId: "cid-1",
    });
    panel.emitMessage({
      type: "send",
      text: "Queued 2",
      attachments: [],
      clientId: "cid-2",
    });
    await flushMicrotasks();

    panel.emitMessage({ type: "sendQueuedNow", id: "cid-2" });
    await flushMicrotasks();

    expect(sim.cancelMock).not.toHaveBeenCalled();
    expect(sim.promptMock).toHaveBeenCalledTimes(2);
    expect(sim.turns[0].settled).toBe(true);

    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "Reply 2",
    });
    sim.settleActive("sim-sess-1");
    await flushMicrotasks();

    expect(sim.promptMock).toHaveBeenCalledTimes(3);
    sim.settleActive("sim-sess-1");
    await flushMicrotasks();

    const errors = panel.posted.filter(
      (m) => (m as { type: string }).type === "error",
    );
    expect(errors).toEqual([]);
    chat.dispose();
  });

  it("cancels and awaits settlement before sending when permission is pending under interrupt", async () => {
    mocks.setConfigValue("queueBehavior", "interrupt");
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();

    const permOutcomePromise = sim.requestPermission(
      "sim-sess-1",
      "perm-1",
      "Run rm",
    );
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "New direction", attachments: [] });
    await flushMicrotasks();

    expect(await permOutcomePromise).toEqual({ outcome: "cancelled" });
    expect(sim.cancelMock).toHaveBeenCalledTimes(1);
    expect(sim.promptMock).toHaveBeenCalledTimes(1);

    sim.settleCancel("sim-sess-1");
    await flushMicrotasks();

    expect(sim.promptMock).toHaveBeenCalledTimes(2);
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "Fresh answer",
    });
    sim.settleActive("sim-sess-1");
    await flushMicrotasks();

    const errors = panel.posted.filter(
      (m) => (m as { type: string }).type === "error",
    );
    expect(errors).toEqual([]);
    expect(latestState(panel.posted).messages.at(-1)?.text).toBe(
      "Fresh answer",
    );
    chat.dispose();
  });

  it("cancels and awaits settlement before Send now when elicitation is pending", async () => {
    mocks.setConfigValue("queueBehavior", "queue");
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();
    panel.emitMessage({
      type: "send",
      text: "Send me now",
      attachments: [],
      clientId: "cid-elicit",
    });
    await flushMicrotasks();

    const elicitPromise = sim.requestElicitation(
      "sim-sess-1",
      "elicit-1",
      "Need answer",
    );
    await flushMicrotasks();

    panel.emitMessage({ type: "sendQueuedNow", id: "cid-elicit" });
    await flushMicrotasks();

    expect(await elicitPromise).toEqual({ action: "cancel" });
    expect(sim.cancelMock).toHaveBeenCalledTimes(1);
    expect(sim.promptMock).toHaveBeenCalledTimes(1);

    sim.settleCancel("sim-sess-1");
    await flushMicrotasks();

    expect(sim.promptMock).toHaveBeenCalledTimes(2);
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "Done after elicit cancel",
    });
    sim.settleActive("sim-sess-1");
    await flushMicrotasks();

    const errors = panel.posted.filter(
      (m) => (m as { type: string }).type === "error",
    );
    expect(errors).toEqual([]);
    expect(latestState(panel.posted).messages.at(-1)?.text).toBe(
      "Done after elicit cancel",
    );
    chat.dispose();
  });

  it("awaits cancel settlement and drops late Turn 1 chunks when sending immediately after Stop", async () => {
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();

    panel.emitMessage({ type: "cancel" });
    await flushMicrotasks();
    expect(sim.cancelMock).toHaveBeenCalledTimes(1);

    panel.emitMessage({ type: "send", text: "Turn 2", attachments: [] });
    await flushMicrotasks();
    expect(sim.promptMock).toHaveBeenCalledTimes(1);

    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "LATE_TURN_1_LEAK",
    });
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "agent_thought_chunk",
      content: "LATE_THOUGHT",
    });
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "late-tool",
      title: "Late tool",
      status: "in_progress",
    });

    sim.settleCancel("sim-sess-1");
    await flushMicrotasks();

    expect(sim.promptMock).toHaveBeenCalledTimes(2);
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "Clean Turn 2",
    });
    sim.settleActive("sim-sess-1");
    await flushMicrotasks();

    const errors = panel.posted.filter(
      (m) => (m as { type: string }).type === "error",
    );
    expect(errors).toEqual([]);
    const state = latestState(panel.posted);
    const turn2Assistant = state.messages.at(-1)!;
    expect(turn2Assistant.text).toBe("Clean Turn 2");
    expect(turn2Assistant.thoughts).toBeUndefined();
    expect(turn2Assistant.tools).toBeUndefined();
    chat.dispose();
  });

  it("ignores duplicate Stop clicks without extra session/cancel or duplicate notice", async () => {
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();

    panel.emitMessage({ type: "cancel" });
    panel.emitMessage({ type: "cancel" });
    await flushMicrotasks();

    expect(sim.cancelMock).toHaveBeenCalledTimes(1);
    const notices = latestState(panel.posted).messages.filter(
      (m) => m.role === "notice" && m.text === "Generation stopped",
    );
    expect(notices).toHaveLength(1);

    sim.settleCancel("sim-sess-1");
    await flushMicrotasks();
    panel.emitMessage({ type: "cancel" });
    await flushMicrotasks();
    expect(sim.cancelMock).toHaveBeenCalledTimes(1);
    chat.dispose();
  });

  it("preserves queued prompts, clears pendingPermissions, and fails in-progress tools on prompt error, while completing them on success", async () => {
    mocks.setConfigValue("queueBehavior", "queue");
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();
    panel.emitMessage({ type: "send", text: "Keep queued", attachments: [] });
    await flushMicrotasks();

    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "tool-err",
      title: "Build",
      status: "in_progress",
    });
    const permPromise = sim.requestPermission(
      "sim-sess-1",
      "perm-err",
      "Run build",
    );
    await flushMicrotasks();

    sim.rejectActive("sim-sess-1", new Error("Transient server failure"));
    await flushMicrotasks();

    expect(await permPromise).toEqual({ outcome: "cancelled" });
    expect(sim.promptMock).toHaveBeenCalledTimes(1);
    const errState = latestState(panel.posted);
    expect(errState.queued.map((q) => q.text)).toEqual(["Keep queued"]);
    expect(errState.pendingPermission).toBeUndefined();
    expect(errState.messages.at(-1)?.tools?.[0].status).toBe("failed");

    panel.emitMessage({
      type: "sendQueuedNow",
      id: errState.queued[0].id,
    });
    await flushMicrotasks();

    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "tool-ok",
      title: "Lint",
      status: "in_progress",
    });
    sim.settleActive("sim-sess-1");
    await flushMicrotasks();

    const okState = latestState(panel.posted);
    expect(okState.messages.at(-1)?.tools?.[0].status).toBe("completed");
    chat.dispose();
  });

  it("promotes remaining pending permissions and elicitations and cancels stale permissions after await", async () => {
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();

    const p1 = sim.requestPermission("sim-sess-1", "p-1", "Cmd 1");
    const p2 = sim.requestPermission("sim-sess-1", "p-2", "Cmd 2");
    await flushMicrotasks();

    panel.emitMessage({
      type: "resolvePermission",
      requestId: "p-2",
      optionId: "allow_once",
    });
    await flushMicrotasks();

    expect(await p2).toEqual({ outcome: "selected", optionId: "allow_once" });
    const promotedPermEvents = panel.posted.filter(
      (m) => (m as { type: string }).type === "permissionRequest",
    ) as Array<{ prompt: { requestId: string } }>;
    expect(promotedPermEvents.at(-1)?.prompt.requestId).toBe("p-1");

    let resolveRuleSave!: () => void;
    mocks.addPermissionRule.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRuleSave = () =>
            resolve({
              allow: [],
              ask: [],
              deny: [],
              allowNonWorkspaceAccess: false,
              enableTerminalSandbox: false,
              settingsPath: "/tmp/settings.json",
            });
        }),
    );

    const pStaleSave = sim.requestPermission(
      "sim-sess-1",
      "p-save",
      "Run shell command",
      [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }],
      JSON.stringify({ CommandLine: "git status" }),
    );
    await flushMicrotasks();

    panel.emitMessage({
      type: "resolvePermission",
      requestId: "p-save",
      optionId: "allow_once",
      alwaysAllow: true,
    });
    await flushMicrotasks();

    panel.emitMessage({ type: "cancel" });
    await flushMicrotasks();
    resolveRuleSave();
    await flushMicrotasks();

    expect(await p1).toEqual({ outcome: "cancelled" });
    expect(await pStaleSave).toEqual({ outcome: "cancelled" });
    sim.settleCancel("sim-sess-1");
    await flushMicrotasks();

    let resolveConfigRead!: () => void;
    mocks.readPermissionsConfig.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConfigRead = () =>
            resolve({
              allow: [],
              ask: [],
              deny: [],
              allowNonWorkspaceAccess: false,
              enableTerminalSandbox: false,
              settingsPath: "/tmp/settings.json",
            });
        }),
    );

    panel.emitMessage({ type: "send", text: "Turn 2", attachments: [] });
    await flushMicrotasks();
    const pStaleRead = sim.requestPermission("sim-sess-1", "p-read", "Cmd 3");
    await flushMicrotasks();
    panel.emitMessage({ type: "cancel" });
    await flushMicrotasks();
    resolveConfigRead();
    await flushMicrotasks();
    expect(await pStaleRead).toEqual({ outcome: "cancelled" });
    sim.settleCancel("sim-sess-1");
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 3", attachments: [] });
    await flushMicrotasks();
    const e1 = sim.requestElicitation("sim-sess-1", "e-1", "Question 1");
    const e2 = sim.requestElicitation("sim-sess-1", "e-2", "Question 2");
    await flushMicrotasks();

    panel.emitMessage({
      type: "resolveElicitation",
      requestId: "e-2",
      action: "decline",
    });
    await flushMicrotasks();

    expect(await e2).toEqual({ action: "decline" });
    const promotedElicitEvents = panel.posted.filter(
      (m) => (m as { type: string }).type === "elicitationRequest",
    ) as Array<{ prompt: { requestId: string } }>;
    expect(promotedElicitEvents.at(-1)?.prompt.requestId).toBe("e-1");

    panel.emitMessage({
      type: "resolveElicitation",
      requestId: "e-1",
      action: "cancel",
    });
    await flushMicrotasks();
    expect(await e1).toEqual({ action: "cancel" });
    sim.settleActive("sim-sess-1");
    await flushMicrotasks();
    chat.dispose();
  });

  it("uses clientId for queued items and reconciles state on missing queue IDs and config/mode errors", async () => {
    mocks.setConfigValue("queueBehavior", "queue");
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();
    panel.emitMessage({
      type: "send",
      text: "Queued with client id",
      attachments: [],
      clientId: "client-q-99",
    });
    await flushMicrotasks();

    expect(latestState(panel.posted).queued[0].id).toBe("client-q-99");

    panel.posted.length = 0;
    panel.emitMessage({ type: "removeQueued", id: "non-existent" });
    await flushMicrotasks();
    expect(
      panel.posted.some((m) => (m as { type: string }).type === "state"),
    ).toBe(true);

    panel.posted.length = 0;
    panel.emitMessage({ type: "sendQueuedNow", id: "non-existent" });
    await flushMicrotasks();
    expect(
      panel.posted.some((m) => (m as { type: string }).type === "state"),
    ).toBe(true);

    sim.setModeMock.mockRejectedValueOnce(new Error("mode failed"));
    panel.posted.length = 0;
    panel.emitMessage({ type: "setMode", modeId: "default" });
    await flushMicrotasks();
    expect(panel.posted.map((m) => (m as { type: string }).type)).toEqual([
      "state",
      "error",
    ]);

    sim.setConfigOptionMock.mockRejectedValueOnce(new Error("config failed"));
    panel.posted.length = 0;
    panel.emitMessage({
      type: "setConfig",
      configId: "model",
      value: "gemini-2.5-flash",
    });
    await flushMicrotasks();
    expect(panel.posted.map((m) => (m as { type: string }).type)).toEqual([
      "state",
      "error",
    ]);

    sim.settleActive("sim-sess-1");
    await flushMicrotasks();
    sim.settleActive("sim-sess-1");
    await flushMicrotasks();
    chat.dispose();
  });

  it("recovers from -32603 waiting-for-input and cancelling races via retry fallback", async () => {
    mocks.setConfigValue("queueBehavior", "interrupt");
    let resolveTurn1!: (res: { stopReason: string }) => void;
    let promptCalls = 0;
    const cancelMock = vi.fn(() => {
      queueMicrotask(() => resolveTurn1({ stopReason: "cancelled" }));
    });
    const promptMock = vi.fn(() => {
      promptCalls += 1;
      if (promptCalls === 1) {
        return new Promise<{ stopReason: string }>((resolve) => {
          resolveTurn1 = resolve;
        });
      }
      if (promptCalls === 2) {
        return Promise.reject(
          new Error(
            "Can't add this prompt to session sess-fb: the running prompt is waiting for a permission or question answer (code -32603)",
          ),
        );
      }
      return Promise.resolve({ stopReason: "end_turn" });
    });

    const acp = {
      onUpdate: () => () => undefined,
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      newSession: vi.fn(async () => ({
        sessionId: "sess-fb",
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      prompt: promptMock,
      setMode: vi.fn(async () => undefined),
      cancel: cancelMock,
    } as unknown as AcpClient;

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();
    panel.emitMessage({ type: "send", text: "Turn 2", attachments: [] });
    await flushMicrotasks();

    expect(cancelMock).toHaveBeenCalledWith("sess-fb");
    expect(promptMock).toHaveBeenCalledTimes(3);
    const errors = panel.posted.filter(
      (m) => (m as { type: string }).type === "error",
    );
    expect(errors).toEqual([]);
    chat.dispose();
  });

  it("finishes prior streaming assistant and updates webview when user_message_chunk arrives mid-turn", async () => {
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Start task", attachments: [] });
    await flushMicrotasks();

    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "First part",
    });
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "t-mid",
      title: "Read file",
      status: "in_progress",
    });

    panel.posted.length = 0;
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "user_message_chunk",
      content: "Follow-",
    });

    const stateAfterFirstChunk = panel.posted.find(
      (m) => (m as { type: string }).type === "state",
    ) as { state: ChatState } | undefined;
    expect(stateAfterFirstChunk).toBeDefined();
    const firstAssistant = stateAfterFirstChunk!.state.messages.find(
      (m) => m.role === "assistant",
    );
    expect(firstAssistant?.text).toBe("First part");
    expect(firstAssistant?.streaming).toBe(false);
    expect(firstAssistant?.tools?.[0]?.status).toBe("in_progress");

    panel.posted.length = 0;
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "user_message_chunk",
      content: "up",
    });

    const stateAfterSecondChunk = panel.posted.find(
      (m) => (m as { type: string }).type === "state",
    ) as { state: ChatState } | undefined;
    expect(stateAfterSecondChunk).toBeDefined();
    expect(
      stateAfterSecondChunk!.state.messages
        .filter((m) => m.role === "user")
        .map((m) => m.text),
    ).toEqual(["Start task", "Follow-up"]);

    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "Second part",
    });
    sim.settleActive("sim-sess-1");
    await flushMicrotasks();

    const assistants = stateAfterSecondChunk!.state.messages.filter(
      (m) => m.role === "assistant",
    );
    expect(assistants.map((m) => ({ text: m.text, streaming: m.streaming }))).toEqual([
      { text: "First part", streaming: false },
      { text: "Second part", streaming: false },
    ]);
    expect(assistants[0].tools?.[0]?.status).toBe("completed");

    const turnDone = panel.posted.find(
      (m) => (m as { type: string }).type === "turnDone",
    ) as { messageId?: string } | undefined;
    expect(turnDone?.messageId).toBe(assistants[1].id);

    chat.dispose();
  });

  it("drops empty active assistant placeholder on live user_message_chunk without merging into prior user message", async () => {
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Initial prompt", attachments: [] });
    await flushMicrotasks();

    panel.posted.length = 0;
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "user_message_chunk",
      content: "Injected",
    });

    const stateAfterChunk = panel.posted.find(
      (m) => (m as { type: string }).type === "state",
    ) as { state: ChatState } | undefined;
    expect(stateAfterChunk).toBeDefined();
    expect(
      stateAfterChunk!.state.messages.map((m) => ({
        role: m.role,
        text: m.text,
      })),
    ).toEqual([
      { role: "user", text: "Initial prompt" },
      { role: "user", text: "Injected" },
    ]);

    chat.dispose();
  });

  it("marks in-progress tool calls completed rather than failed when steering starts a new prompt", async () => {
    mocks.setConfigValue("queueBehavior", "interrupt");
    const sim = createStatefulAcpMock();
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      sim.acp,
      new DiffContentProvider(),
      makeSidebar(),
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Turn 1", attachments: [] });
    await flushMicrotasks();
    sim.emitUpdate("sim-sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "t-steer",
      title: "Search",
      status: "in_progress",
    });

    panel.emitMessage({ type: "send", text: "Steer 2", attachments: [] });
    await flushMicrotasks();

    const state = latestState(panel.posted);
    const firstAssistant = state.messages.find((m) => m.role === "assistant");
    expect(firstAssistant?.streaming).toBe(false);
    expect(firstAssistant?.tools?.[0]?.status).toBe("completed");

    chat.dispose();
  });
});

describe("ChatController native notifications", () => {
  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };

  interface PendingPrompt {
    resolve: (res: { stopReason?: string }) => void;
    reject: (err: Error) => void;
  }

  const makeHarness = (currentModeId = "default") => {
    let permissionListener: ((req: AcpPermissionRequest) => void) | undefined;
    let elicitationListener: ((req: AcpElicitationRequest) => void) | undefined;
    const prompts: PendingPrompt[] = [];

    const acp = {
      onUpdate: () => () => undefined,
      onPermission: (cb: (req: AcpPermissionRequest) => void) => {
        permissionListener = cb;
        return () => {
          permissionListener = undefined;
        };
      },
      onElicitation: (cb: (req: AcpElicitationRequest) => void) => {
        elicitationListener = cb;
        return () => {
          elicitationListener = undefined;
        };
      },
      newSession: vi.fn(async () => ({
        sessionId: "sess-notify",
        configOptions: [],
        modes: [
          { id: "default", name: "Default" },
          { id: "auto", name: "Auto" },
        ],
        currentModeId,
      })),
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: [],
        modes: [],
        currentModeId,
      })),
      prompt: vi.fn(
        () =>
          new Promise<{ stopReason?: string }>((resolve, reject) => {
            prompts.push({ resolve, reject });
          }),
      ),
      setMode: vi.fn(async () => undefined),
      setConfigOption: vi.fn(async () => []),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const setTabStatus = vi.fn();
    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      setTabStatus,
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    return {
      chat,
      prompts,
      setTabStatus,
      emitPermission: (req: AcpPermissionRequest) => permissionListener?.(req),
      emitElicitation: (req: AcpElicitationRequest) =>
        elicitationListener?.(req),
    };
  };

  beforeEach(() => {
    mocks.reset();
  });

  it("notifies on turn completion only when unfocused, enabled, uncancelled, and queue is empty", async () => {
    mocks.setConfigValue("queueBehavior", "queue");
    const { chat, prompts } = makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    mocks.windowState.focused = true;
    panel.emitMessage({ type: "send", text: "Focused turn", attachments: [] });
    await flushMicrotasks();
    prompts[0].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(mocks.sendNativeNotification).not.toHaveBeenCalled();

    mocks.windowState.focused = false;
    panel.emitMessage({ type: "send", text: "First queued", attachments: [] });
    await flushMicrotasks();
    panel.emitMessage({ type: "send", text: "Second queued", attachments: [] });
    await flushMicrotasks();
    prompts[1].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(mocks.sendNativeNotification).not.toHaveBeenCalled();

    prompts[2].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(mocks.sendNativeNotification).toHaveBeenCalledTimes(1);
    expect(mocks.sendNativeNotification).toHaveBeenCalledWith(
      "Agy Code — Done",
      "Focused turn",
      {
        launchUri: "vscode://boymep.agy-code/focus?session=sess-notify",
        appUserModelId: undefined,
        darwinBundleId: undefined,
      },
    );

    mocks.sendNativeNotification.mockClear();
    panel.emitMessage({ type: "send", text: "Cancelled turn", attachments: [] });
    await flushMicrotasks();
    prompts[3].resolve({ stopReason: "cancelled" });
    await flushMicrotasks();
    expect(mocks.sendNativeNotification).not.toHaveBeenCalled();

    mocks.setConfigValue("notifications", false);
    panel.emitMessage({ type: "send", text: "Muted turn", attachments: [] });
    await flushMicrotasks();
    prompts[4].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(mocks.sendNativeNotification).not.toHaveBeenCalled();

    chat.dispose();
  });

  it("notifies on turn error when unfocused and suppresses when cancelled", async () => {
    const { chat, prompts } = makeHarness();
    mocks.windowState.focused = false;

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Failing task", attachments: [] });
    await flushMicrotasks();
    prompts[0].reject(new Error("Rate limit exceeded"));
    await flushMicrotasks();

    expect(mocks.sendNativeNotification).toHaveBeenCalledTimes(1);
    expect(mocks.sendNativeNotification).toHaveBeenCalledWith(
      "Agy Code — Error",
      "Rate limit exceeded",
      {
        launchUri: "vscode://boymep.agy-code/focus?session=sess-notify",
        appUserModelId: undefined,
        darwinBundleId: undefined,
      },
    );

    mocks.sendNativeNotification.mockClear();
    panel.emitMessage({ type: "send", text: "Cancel before fail", attachments: [] });
    await flushMicrotasks();
    panel.emitMessage({ type: "cancel" });
    await flushMicrotasks();
    prompts[1].reject(new Error("Aborted"));
    await flushMicrotasks();
    expect(mocks.sendNativeNotification).not.toHaveBeenCalled();

    chat.dispose();
  });

  it("notifies for manual permission prompts and skips auto-approved or auto-denied rules", async () => {
    const { chat, emitPermission } = makeHarness();
    mocks.windowState.focused = false;

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Run checks", attachments: [] });
    await flushMicrotasks();

    const options: PermissionOption[] = [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ];

    mocks.readPermissionsConfig.mockResolvedValueOnce({
      allow: ["command(npm test*)"],
      ask: [],
      deny: [],
      allowNonWorkspaceAccess: false,
      enableTerminalSandbox: false,
      settingsPath: "/tmp/settings.json",
    });
    const autoAllowResolve = vi.fn<(outcome: PermissionOutcome) => void>();
    emitPermission({
      requestId: "perm-auto",
      sessionId: "sess-notify",
      title: "Run command",
      detail: JSON.stringify({ CommandLine: "npm test" }),
      options,
      resolve: autoAllowResolve,
    });
    await flushMicrotasks();
    expect(autoAllowResolve).toHaveBeenCalledWith({
      outcome: "selected",
      optionId: "allow",
    });
    expect(mocks.sendNativeNotification).not.toHaveBeenCalled();

    mocks.readPermissionsConfig.mockResolvedValueOnce({
      allow: [],
      ask: [],
      deny: ["command(rm -rf*)"],
      allowNonWorkspaceAccess: false,
      enableTerminalSandbox: false,
      settingsPath: "/tmp/settings.json",
    });
    const autoDenyResolve = vi.fn<(outcome: PermissionOutcome) => void>();
    emitPermission({
      requestId: "perm-deny",
      sessionId: "sess-notify",
      title: "Run command",
      detail: JSON.stringify({ CommandLine: "rm -rf /tmp/foo" }),
      options,
      resolve: autoDenyResolve,
    });
    await flushMicrotasks();
    expect(autoDenyResolve).toHaveBeenCalledWith({ outcome: "cancelled" });
    expect(mocks.sendNativeNotification).not.toHaveBeenCalled();

    const manualResolve = vi.fn<(outcome: PermissionOutcome) => void>();
    emitPermission({
      requestId: "perm-manual",
      sessionId: "sess-notify",
      title: "Execute git push",
      detail: JSON.stringify({ CommandLine: "git push origin main" }),
      options,
      resolve: manualResolve,
    });
    await flushMicrotasks();
    expect(mocks.sendNativeNotification).toHaveBeenCalledTimes(1);
    expect(mocks.sendNativeNotification).toHaveBeenCalledWith(
      "Agy Code — Approval needed",
      "Execute git push",
      {
        launchUri: "vscode://boymep.agy-code/focus?session=sess-notify",
        appUserModelId: undefined,
        darwinBundleId: undefined,
      },
    );

    mocks.sendNativeNotification.mockClear();
    panel.emitMessage({ type: "setMode", modeId: "bypass" });
    await flushMicrotasks();
    const bypassResolve = vi.fn<(outcome: PermissionOutcome) => void>();
    emitPermission({
      requestId: "perm-bypass",
      sessionId: "sess-notify",
      title: "Run bypass command",
      detail: JSON.stringify({ CommandLine: "echo hi" }),
      options,
      resolve: bypassResolve,
    });
    await flushMicrotasks();
    expect(bypassResolve).toHaveBeenCalledWith({
      outcome: "selected",
      optionId: "allow",
    });
    expect(mocks.sendNativeNotification).not.toHaveBeenCalled();

    chat.dispose();
  });

  it("notifies for elicitation requests when unfocused and respects updateSetting toggle", async () => {
    const { chat, emitElicitation } = makeHarness();
    mocks.windowState.focused = false;

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Deploy app", attachments: [] });
    await flushMicrotasks();

    const schema: ElicitationSchema = {
      type: "object",
      properties: { env: { type: "string", title: "Environment" } },
    };

    emitElicitation({
      requestId: "elicit-1",
      sessionId: "sess-notify",
      mode: "form",
      message: "Select target environment",
      requestedSchema: schema,
      resolve: vi.fn<(result: ElicitationResult) => void>(),
    });
    await flushMicrotasks();

    expect(mocks.sendNativeNotification).toHaveBeenCalledTimes(1);
    expect(mocks.sendNativeNotification).toHaveBeenCalledWith(
      "Agy Code — Input needed",
      "Select target environment",
      {
        launchUri: "vscode://boymep.agy-code/focus?session=sess-notify",
        appUserModelId: undefined,
        darwinBundleId: undefined,
      },
    );

    mocks.sendNativeNotification.mockClear();
    panel.emitMessage({
      type: "updateSetting",
      key: "notifications",
      value: false,
    });
    await flushMicrotasks();

    emitElicitation({
      requestId: "elicit-2",
      sessionId: "sess-notify",
      mode: "form",
      message: "Confirm rollout",
      requestedSchema: schema,
      resolve: vi.fn<(result: ElicitationResult) => void>(),
    });
    await flushMicrotasks();

    expect(mocks.sendNativeNotification).not.toHaveBeenCalled();

    chat.dispose();
  });

  it("trims whitespace-only notification bodies before fallback and avoids readExtensionSettings", async () => {
    const { chat, prompts, emitPermission, emitElicitation } = makeHarness();
    mocks.windowState.focused = false;

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    mocks.readExtensionSettings.mockClear();
    panel.emitMessage({ type: "send", text: "Deploy service", attachments: [] });
    await flushMicrotasks();

    emitPermission({
      requestId: "perm-ws",
      sessionId: "sess-notify",
      title: "   \n\t ",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      resolve: vi.fn<(outcome: PermissionOutcome) => void>(),
    });
    await flushMicrotasks();
    expect(mocks.sendNativeNotification).toHaveBeenLastCalledWith(
      "Agy Code — Approval needed",
      "Deploy service",
      {
        launchUri: "vscode://boymep.agy-code/focus?session=sess-notify",
        appUserModelId: undefined,
        darwinBundleId: undefined,
      },
    );

    emitElicitation({
      requestId: "elicit-ws",
      sessionId: "sess-notify",
      mode: "form",
      message: "  \t ",
      requestedSchema: { type: "object", properties: {} },
      resolve: vi.fn<(result: ElicitationResult) => void>(),
    });
    await flushMicrotasks();
    expect(mocks.sendNativeNotification).toHaveBeenLastCalledWith(
      "Agy Code — Input needed",
      "Deploy service",
      {
        launchUri: "vscode://boymep.agy-code/focus?session=sess-notify",
        appUserModelId: undefined,
        darwinBundleId: undefined,
      },
    );

    prompts[0].reject(new Error("   \n "));
    await flushMicrotasks();
    expect(mocks.sendNativeNotification).toHaveBeenLastCalledWith(
      "Agy Code — Error",
      "Deploy service",
      {
        launchUri: "vscode://boymep.agy-code/focus?session=sess-notify",
        appUserModelId: undefined,
        darwinBundleId: undefined,
      },
    );

    expect(mocks.readExtensionSettings).not.toHaveBeenCalled();

    chat.dispose();
  });
});

describe("ChatController resolveImage revalidation", () => {
  const makeHarness = () => {
    const acp = {
      onUpdate: () => () => undefined,
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      newSession: vi.fn(async () => ({
        sessionId: "sess-img",
        configOptions: [],
        modes: [{ id: "auto", name: "Auto" }],
        currentModeId: "auto",
      })),
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: [],
        modes: [],
        currentModeId: "auto",
      })),
      prompt: vi.fn(async () => ({ stopReason: "end_turn" })),
      setMode: vi.fn(async () => undefined),
      setConfigOption: vi.fn(async () => []),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );
    return { chat };
  };

  beforeEach(() => {
    mocks.reset();
  });

  it("returns version and epoch, skips readFile when unchanged, refreshes on same-mtime size change or mtime change, and reports deletion", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agy-img-"));
    const imgPath = join(dir, "shot.png");
    const v1 = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]);
    const v2SameMtime = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4, 9, 10, 11, 12]);
    const v3NewMtime = Buffer.from([137, 80, 78, 71, 5, 6, 7, 8]);
    const { chat } = makeHarness();

    try {
      const t1 = new Date(1_700_000_001_000);
      await writeFile(imgPath, v1);
      await utimes(imgPath, t1, t1);

      await chat.openNewSession();
      const panel = mocks.panels[0];
      panel.emitMessage({ type: "ready" });

      const replies = () =>
        panel.posted.filter(
          (m): m is Record<string, unknown> =>
            typeof m === "object" &&
            m !== null &&
            (m as { type?: string }).type === "imageResolved",
        );

      panel.emitMessage({ type: "resolveImage", src: imgPath, epoch: 3 });
      await vi.waitFor(() => expect(replies()).toHaveLength(1));

      const first = replies()[0];
      expect(first.src).toBe(imgPath);
      expect(first.dataUrl).toBe(`data:image/png;base64,${v1.toString("base64")}`);
      expect(typeof first.version).toBe("string");
      expect(String(first.version).endsWith(`:${v1.length}`)).toBe(true);
      expect(first.epoch).toBe(3);
      expect(first.unchanged).toBeUndefined();
      expect(mocks.readFilePaths.filter((p) => p === imgPath)).toHaveLength(1);

      panel.emitMessage({
        type: "resolveImage",
        src: imgPath,
        version: first.version,
        epoch: 4,
      });
      await vi.waitFor(() => expect(replies()).toHaveLength(2));

      const second = replies()[1];
      expect(second).toEqual({
        type: "imageResolved",
        src: imgPath,
        version: first.version,
        unchanged: true,
        epoch: 4,
      });
      expect("dataUrl" in second).toBe(false);
      expect(mocks.readFilePaths.filter((p) => p === imgPath)).toHaveLength(1);

      await writeFile(imgPath, v2SameMtime);
      await utimes(imgPath, t1, t1);

      panel.emitMessage({
        type: "resolveImage",
        src: imgPath,
        version: first.version,
        epoch: 5,
      });
      await vi.waitFor(() => expect(replies()).toHaveLength(3));

      const third = replies()[2];
      expect(third.src).toBe(imgPath);
      expect(third.dataUrl).toBe(
        `data:image/png;base64,${v2SameMtime.toString("base64")}`,
      );
      expect(typeof third.version).toBe("string");
      expect(third.version).not.toBe(first.version);
      expect(String(third.version).endsWith(`:${v2SameMtime.length}`)).toBe(true);
      expect(third.epoch).toBe(5);
      expect(third.unchanged).toBeUndefined();
      expect(mocks.readFilePaths.filter((p) => p === imgPath)).toHaveLength(2);

      const t2 = new Date(1_700_000_005_000);
      await writeFile(imgPath, v3NewMtime);
      await utimes(imgPath, t2, t2);

      panel.emitMessage({
        type: "resolveImage",
        src: imgPath,
        version: third.version,
        epoch: 6,
      });
      await vi.waitFor(() => expect(replies()).toHaveLength(4));

      const fourth = replies()[3];
      expect(fourth.src).toBe(imgPath);
      expect(fourth.dataUrl).toBe(
        `data:image/png;base64,${v3NewMtime.toString("base64")}`,
      );
      expect(fourth.version).not.toBe(third.version);
      expect(fourth.epoch).toBe(6);
      expect(fourth.unchanged).toBeUndefined();
      expect(mocks.readFilePaths.filter((p) => p === imgPath)).toHaveLength(3);

      await unlink(imgPath);
      panel.emitMessage({
        type: "resolveImage",
        src: imgPath,
        version: fourth.version,
        epoch: 7,
      });
      await vi.waitFor(() => expect(replies()).toHaveLength(5));

      const fifth = replies()[4];
      expect(fifth.src).toBe(imgPath);
      expect(typeof fifth.error).toBe("string");
      expect(fifth.epoch).toBe(7);
      expect("dataUrl" in fifth).toBe(false);
      expect(fifth.unchanged).toBeUndefined();
    } finally {
      chat.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("ChatController artifacts modal", () => {
  const makeHarness = () => {
    const acp = {
      onUpdate: () => () => undefined,
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      newSession: vi.fn(async () => ({
        sessionId: "sess-artifact",
        configOptions: [],
        modes: [{ id: "auto", name: "Auto" }],
        currentModeId: "auto",
      })),
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: [],
        modes: [],
        currentModeId: "auto",
      })),
      prompt: vi.fn(async () => ({ stopReason: "end_turn" })),
      cancel: vi.fn(async () => undefined),
      setConfigOption: vi.fn(async () => []),
      setMode: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: () => undefined,
      getSessionUpdatedAt: () => undefined,
      applyServerSessions: vi.fn(),
    };

    const output = { appendLine: vi.fn() } as unknown as vscode.OutputChannel;
    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
      output,
    );
    return { chat };
  };

  beforeEach(() => {
    mocks.reset();
  });

  it("loads session artifacts via loadModal and opens artifacts in preview or source while blocking outside paths", async () => {
    const brainDir = await mkdtemp(join(tmpdir(), "agy-chat-artifact-"));
    const outsideDir = await mkdtemp(join(tmpdir(), "agy-chat-outside-"));
    const planPath = join(brainDir, "plan.md");
    const nonMdPath = join(brainDir, "notes.txt");
    const outsidePath = join(outsideDir, "secret.md");
    const { chat } = makeHarness();

    try {
      await writeFile(planPath, "# Implementation Plan\n", "utf8");
      await writeFile(nonMdPath, "plain text", "utf8");
      await writeFile(outsidePath, "# Secret\n", "utf8");

      const sampleItems = [
        {
          name: "plan.md",
          title: "Implementation Plan",
          summary: "Step-by-step plan",
          path: planPath,
          size: 22,
          mtimeMs: 1_700_000_000_000,
        },
      ];
      mocks.listSessionArtifacts.mockResolvedValue({
        sessionId: "sess-artifact",
        dir: brainDir,
        items: sampleItems,
      });
      mocks.resolveBrainDir.mockReturnValue(brainDir);

      await chat.openNewSession();
      const panel = mocks.panels[0];
      panel.emitMessage({ type: "ready" });

      panel.emitMessage({ type: "loadModal", kind: "artifact" });
      await vi.waitFor(() =>
        expect(
          panel.posted.some(
            (m) =>
              typeof m === "object" &&
              m !== null &&
              (m as { type?: string }).type === "modalData" &&
              (m as { data?: { kind?: string } }).data?.kind === "artifact",
          ),
        ).toBe(true),
      );

      expect(mocks.listSessionArtifacts).toHaveBeenCalledWith("sess-artifact");
      const modalMsg = panel.posted.find(
        (m): m is { type: "modalData"; data: Record<string, unknown> } =>
          typeof m === "object" &&
          m !== null &&
          (m as { type?: string }).type === "modalData",
      );
      expect(modalMsg?.data).toEqual({
        kind: "artifact",
        sessionId: "sess-artifact",
        dir: brainDir,
        items: sampleItems,
      });

      panel.emitMessage({
        type: "openArtifact",
        path: planPath,
        mode: "preview",
      });
      await vi.waitFor(() =>
        expect(mocks.executeCommand).toHaveBeenCalledWith(
          "markdown.showPreview",
          expect.objectContaining({ fsPath: planPath }),
        ),
      );
      expect(mocks.showTextDocument).not.toHaveBeenCalled();

      mocks.executeCommand.mockRejectedValueOnce(new Error("preview unavailable"));
      panel.emitMessage({
        type: "openArtifact",
        path: planPath,
        mode: "preview",
      });
      await vi.waitFor(() => expect(mocks.showTextDocument).toHaveBeenCalledTimes(1));
      expect(mocks.openTextDocument).toHaveBeenCalledWith(
        expect.objectContaining({ fsPath: planPath }),
      );

      mocks.executeCommand.mockClear();
      mocks.openTextDocument.mockClear();
      mocks.showTextDocument.mockClear();

      panel.emitMessage({
        type: "openArtifact",
        path: planPath,
        mode: "source",
      });
      await vi.waitFor(() => expect(mocks.showTextDocument).toHaveBeenCalledTimes(1));
      expect(mocks.openTextDocument).toHaveBeenCalledWith(
        expect.objectContaining({ fsPath: planPath }),
      );
      expect(mocks.showTextDocument).toHaveBeenCalledWith(
        expect.objectContaining({ uri: expect.objectContaining({ fsPath: planPath }) }),
        { preview: false },
      );
      expect(mocks.executeCommand).not.toHaveBeenCalled();

      mocks.executeCommand.mockClear();
      mocks.openTextDocument.mockClear();
      mocks.showTextDocument.mockClear();
      panel.posted.length = 0;

      panel.emitMessage({
        type: "openArtifact",
        path: outsidePath,
        mode: "preview",
      });
      panel.emitMessage({
        type: "openArtifact",
        path: join(brainDir, "..", "escape.md"),
        mode: "source",
      });
      panel.emitMessage({
        type: "openArtifact",
        path: nonMdPath,
        mode: "source",
      });

      await vi.waitFor(() =>
        expect(
          panel.posted.filter(
            (m) =>
              typeof m === "object" &&
              m !== null &&
              (m as { type?: string }).type === "fileError",
          ),
        ).toHaveLength(3),
      );
      expect(mocks.executeCommand).not.toHaveBeenCalled();
      expect(mocks.openTextDocument).not.toHaveBeenCalled();
      expect(mocks.showTextDocument).not.toHaveBeenCalled();
    } finally {
      chat.dispose();
      await rm(brainDir, { recursive: true, force: true });
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it("rejects symlinked artifacts and accepts valid ..notes.md filenames inside brain dir", async () => {
    const brainDir = await mkdtemp(join(tmpdir(), "agy-chat-sym-"));
    const outsideDir = await mkdtemp(join(tmpdir(), "agy-chat-sym-out-"));
    const outsidePath = join(outsideDir, "secret.md");
    const symlinkFilePath = join(brainDir, "leak.md");
    const symlinkDirPath = join(brainDir, "linked-dir");
    const dotDotFilePath = join(brainDir, "..notes.md");
    const { chat } = makeHarness();

    try {
      await writeFile(outsidePath, "# Secret\n", "utf8");
      await writeFile(dotDotFilePath, "# Double Dot Notes\n", "utf8");
      await symlink(outsidePath, symlinkFilePath);
      await symlink(outsideDir, symlinkDirPath);

      mocks.resolveBrainDir.mockReturnValue(brainDir);

      await chat.openNewSession();
      const panel = mocks.panels[0];
      panel.emitMessage({ type: "ready" });
      panel.posted.length = 0;

      panel.emitMessage({
        type: "openArtifact",
        path: symlinkFilePath,
        mode: "preview",
      });
      panel.emitMessage({
        type: "openArtifact",
        path: join(symlinkDirPath, "secret.md"),
        mode: "source",
      });

      await vi.waitFor(() =>
        expect(
          panel.posted.filter(
            (m) =>
              typeof m === "object" &&
              m !== null &&
              (m as { type?: string }).type === "fileError",
          ),
        ).toHaveLength(2),
      );
      expect(mocks.executeCommand).not.toHaveBeenCalled();
      expect(mocks.openTextDocument).not.toHaveBeenCalled();
      expect(mocks.showTextDocument).not.toHaveBeenCalled();

      panel.emitMessage({
        type: "openArtifact",
        path: dotDotFilePath,
        mode: "preview",
      });
      await vi.waitFor(() =>
        expect(mocks.executeCommand).toHaveBeenCalledWith(
          "markdown.showPreview",
          expect.objectContaining({ fsPath: dotDotFilePath }),
        ),
      );
    } finally {
      chat.dispose();
      await rm(brainDir, { recursive: true, force: true });
      await rm(outsideDir, { recursive: true, force: true });
    }
  });
});

describe("ChatController tab status dot", () => {
  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };

  interface PendingPrompt {
    resolve: (res: { stopReason?: string }) => void;
    reject: (err: Error) => void;
  }

  const readIconPaths = (iconPath: unknown): { light?: string; dark?: string } => {
    const icon = iconPath as
      | { light?: { fsPath?: string }; dark?: { fsPath?: string } }
      | undefined;
    return {
      light: icon?.light?.fsPath,
      dark: icon?.dark?.fsPath,
    };
  };

  const expectTabIcon = (
    iconPath: unknown,
    state: "idle" | "running" | "unread",
  ): void => {
    const suffix = state === "idle" ? "" : `-${state}`;
    expect(readIconPaths(iconPath)).toEqual({
      light: `/ext/media/agy-tab-light${suffix}.svg`,
      dark: `/ext/media/agy-tab-dark${suffix}.svg`,
    });
  };

  const makeHarness = (currentModeId = "default") => {
    let permissionListener: ((req: AcpPermissionRequest) => void) | undefined;
    let elicitationListener: ((req: AcpElicitationRequest) => void) | undefined;
    const prompts: PendingPrompt[] = [];

    const acp = {
      onUpdate: () => () => undefined,
      onPermission: (cb: (req: AcpPermissionRequest) => void) => {
        permissionListener = cb;
        return () => {
          permissionListener = undefined;
        };
      },
      onElicitation: (cb: (req: AcpElicitationRequest) => void) => {
        elicitationListener = cb;
        return () => {
          elicitationListener = undefined;
        };
      },
      newSession: vi.fn(async () => ({
        sessionId: "sess-status-dot",
        configOptions: [],
        modes: [
          { id: "default", name: "Default" },
          { id: "auto", name: "Auto" },
        ],
        currentModeId,
      })),
      listSessions: vi.fn(async () => []),
      loadSession: vi.fn(async () => ({
        configOptions: [],
        modes: [],
        currentModeId,
      })),
      prompt: vi.fn(
        () =>
          new Promise<{ stopReason?: string }>((resolve, reject) => {
            prompts.push({ resolve, reject });
          }),
      ),
      setMode: vi.fn(async () => undefined),
      setConfigOption: vi.fn(async () => []),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const setTabStatus = vi.fn();
    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      setTabStatus,
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    return {
      chat,
      prompts,
      setTabStatus,
      emitPermission: (req: AcpPermissionRequest) => permissionListener?.(req),
      emitElicitation: (req: AcpElicitationRequest) =>
        elicitationListener?.(req),
    };
  };

  beforeEach(() => {
    mocks.reset();
  });

  it("transitions idle -> running -> unread on background completion -> idle on focus", async () => {
    const { chat, prompts, setTabStatus } = makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "idle");
    expect(setTabStatus.mock.calls).toEqual([["sess-status-dot", "idle"]]);

    panel.emitMessage({ type: "send", text: "Background task", attachments: [] });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");
    expect(setTabStatus).toHaveBeenLastCalledWith("sess-status-dot", "running");

    panel.emitViewState({ active: false });
    expectTabIcon(panel.iconPath, "running");

    prompts[0].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "unread");
    expect(setTabStatus).toHaveBeenLastCalledWith("sess-status-dot", "unread");

    panel.emitViewState({ active: true });
    expectTabIcon(panel.iconPath, "idle");
    expect(setTabStatus).toHaveBeenLastCalledWith("sess-status-dot", "idle");

    panel.dispose();
    expect(setTabStatus).toHaveBeenLastCalledWith("sess-status-dot", null);

    chat.dispose();
  });

  it("reports sidebar tabStatus for existing sessions and clears it on tab disposal", async () => {
    const { chat, setTabStatus } = makeHarness();

    await chat.openExistingSession("sess-existing-dot", "Existing Session");
    const panel = mocks.panels[0];
    expectTabIcon(panel.iconPath, "idle");
    expect(setTabStatus.mock.calls).toEqual([["sess-existing-dot", "idle"]]);

    panel.dispose();
    expect(setTabStatus).toHaveBeenLastCalledWith("sess-existing-dot", null);

    chat.dispose();
  });

  it("transitions idle -> running -> idle when a turn completes on the active tab", async () => {
    const { chat, prompts } = makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "idle");

    panel.emitMessage({ type: "send", text: "Active task", attachments: [] });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");

    prompts[0].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "idle");

    chat.dispose();
  });

  it("transitions running -> unread on background error -> idle on focus, and running -> idle on active error", async () => {
    const { chat, prompts } = makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Background error", attachments: [] });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");

    panel.emitViewState({ active: false });
    prompts[0].reject(new Error("Request failed"));
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "unread");

    panel.emitViewState({ active: true });
    expectTabIcon(panel.iconPath, "idle");

    panel.emitMessage({ type: "send", text: "Active error", attachments: [] });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");

    prompts[1].reject(new Error("Active failure"));
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "idle");

    chat.dispose();
  });

  it("transitions running -> idle on cancelled turns without marking unread", async () => {
    const { chat, prompts } = makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Cancelled response", attachments: [] });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");

    panel.emitViewState({ active: false });
    prompts[0].resolve({ stopReason: "cancelled" });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "idle");

    panel.emitMessage({ type: "send", text: "User cancel", attachments: [] });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");

    panel.emitViewState({ active: false });
    panel.emitMessage({ type: "cancel" });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "idle");

    prompts[1].reject(new Error("Aborted"));
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "idle");

    chat.dispose();
  });

  it("stays running while draining a queue and only marks unread after the final prompt finishes in background", async () => {
    mocks.setConfigValue("queueBehavior", "queue");
    const { chat, prompts } = makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "First queued", attachments: [] });
    await flushMicrotasks();
    panel.emitMessage({ type: "send", text: "Second queued", attachments: [] });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");

    panel.emitViewState({ active: false });
    prompts[0].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");

    prompts[1].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "unread");

    panel.emitViewState({ active: true });
    expectTabIcon(panel.iconPath, "idle");

    chat.dispose();
  });

  it("switches running -> unread -> running for manual permissions and elicitations, while auto rules stay running", async () => {
    const { chat, prompts, setTabStatus, emitPermission, emitElicitation } =
      makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Run checks", attachments: [] });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");
    panel.emitViewState({ active: false });

    const options: PermissionOption[] = [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ];

    mocks.readPermissionsConfig.mockResolvedValueOnce({
      allow: ["command(npm test*)"],
      ask: [],
      deny: [],
      allowNonWorkspaceAccess: false,
      enableTerminalSandbox: false,
      settingsPath: "/tmp/settings.json",
    });
    emitPermission({
      requestId: "perm-auto-dot",
      sessionId: "sess-status-dot",
      title: "Run command",
      detail: JSON.stringify({ CommandLine: "npm test" }),
      options,
      resolve: vi.fn<(outcome: PermissionOutcome) => void>(),
    });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");

    mocks.readPermissionsConfig.mockResolvedValueOnce({
      allow: [],
      ask: [],
      deny: ["command(rm -rf*)"],
      allowNonWorkspaceAccess: false,
      enableTerminalSandbox: false,
      settingsPath: "/tmp/settings.json",
    });
    emitPermission({
      requestId: "perm-deny-dot",
      sessionId: "sess-status-dot",
      title: "Run command",
      detail: JSON.stringify({ CommandLine: "rm -rf /tmp/foo" }),
      options,
      resolve: vi.fn<(outcome: PermissionOutcome) => void>(),
    });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");

    const manualPermResolve = vi.fn<(outcome: PermissionOutcome) => void>();
    emitPermission({
      requestId: "perm-manual-dot",
      sessionId: "sess-status-dot",
      title: "Execute git push",
      detail: JSON.stringify({ CommandLine: "git push origin main" }),
      options,
      resolve: manualPermResolve,
    });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "unread");
    expect(setTabStatus).toHaveBeenLastCalledWith("sess-status-dot", "unread");

    // Focusing while still awaiting manual approval keeps the attention dot until resolved.
    panel.emitViewState({ active: true });
    expectTabIcon(panel.iconPath, "unread");

    panel.emitMessage({
      type: "resolvePermission",
      requestId: "perm-manual-dot",
      optionId: "allow",
    });
    await flushMicrotasks();
    expect(manualPermResolve).toHaveBeenCalledWith({
      outcome: "selected",
      optionId: "allow",
    });
    expectTabIcon(panel.iconPath, "running");
    expect(setTabStatus).toHaveBeenLastCalledWith("sess-status-dot", "running");

    // Elicitation switches running -> unread and back to running once answered.
    panel.emitViewState({ active: false });
    const schema: ElicitationSchema = {
      type: "object",
      properties: { env: { type: "string", title: "Environment" } },
    };
    const elicitResolve = vi.fn<(result: ElicitationResult) => void>();
    emitElicitation({
      requestId: "elicit-dot",
      sessionId: "sess-status-dot",
      mode: "form",
      message: "Select target environment",
      requestedSchema: schema,
      resolve: elicitResolve,
    });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "unread");

    panel.emitViewState({ active: true });
    expectTabIcon(panel.iconPath, "unread");

    panel.emitMessage({
      type: "resolveElicitation",
      requestId: "elicit-dot",
      action: "accept",
      content: { env: "staging" },
    });
    await flushMicrotasks();
    expect(elicitResolve).toHaveBeenCalledWith({
      action: "accept",
      content: { env: "staging" },
    });
    expectTabIcon(panel.iconPath, "running");

    // Switching to bypass while a manual permission is pending resolves it back to running.
    emitPermission({
      requestId: "perm-bypass-dot",
      sessionId: "sess-status-dot",
      title: "Run deploy",
      detail: JSON.stringify({ CommandLine: "npm run deploy" }),
      options,
      resolve: vi.fn<(outcome: PermissionOutcome) => void>(),
    });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "unread");

    panel.emitMessage({ type: "setMode", modeId: "bypass" });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "running");

    prompts[0].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expectTabIcon(panel.iconPath, "idle");

    chat.dispose();
  });
});

describe("ChatController auth integration", () => {
  beforeEach(() => {
    mocks.reset();
  });

  const flushMicrotasks = async (ticks = 6): Promise<void> => {
    for (let i = 0; i < ticks; i += 1) {
      await Promise.resolve();
    }
  };

  it("marks auth required on -32000, broadcasts authState, and recovers failed tabs via handleAuthRecovered", async () => {
    let signedIn = false;
    const newSession = vi.fn(async () => {
      if (!signedIn) {
        throw new AcpRpcError(-32000, "Authentication required");
      }
      return {
        sessionId: "sess-recovered",
        configOptions: [],
        modes: [{ id: "auto", name: "Auto" }],
        currentModeId: "auto",
      };
    });
    const acp = {
      onUpdate: () => () => undefined,
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      newSession,
      loadSession: vi.fn(),
      prompt: vi.fn(async () => ({ stopReason: "end_turn" })),
      setMode: vi.fn(async () => undefined),
      setConfigOption: vi.fn(async () => []),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const auth = new AuthManager({
      resolveBinary: () => "agy",
      buildEnv: () => ({}),
      execFile: vi.fn(async () => ({
        stdout: "Signed in as user@example.com (Google OAuth).\n",
        stderr: "",
        exitCode: 0,
      })),
    });

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
      undefined,
      undefined,
      undefined,
      auth,
    );

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    expect(auth.getState()).toEqual({
      status: "required",
      message: "Authentication required (code -32000)",
    });

    const initMsgs = panel.posted.filter(
      (m): m is { type: "init"; state: ChatState } =>
        Boolean(m) && typeof m === "object" && (m as { type?: string }).type === "init",
    );
    expect(initMsgs.at(-1)?.state.error).toBeUndefined();

    const authMsgs = panel.posted.filter(
      (m): m is { type: "authState"; auth: { status: string; message?: string } } =>
        Boolean(m) && typeof m === "object" && (m as { type?: string }).type === "authState",
    );
    expect(authMsgs.at(-1)?.auth).toEqual({
      status: "required",
      message: "Authentication required (code -32000)",
    });

    signedIn = true;
    await auth.checkStatus();
    await chat.handleAuthRecovered();
    await flushMicrotasks();

    expect(newSession).toHaveBeenCalledTimes(2);
    const recoveredInit = panel.posted
      .filter(
        (m): m is { type: "init"; state: ChatState } =>
          Boolean(m) && typeof m === "object" && (m as { type?: string }).type === "init",
      )
      .at(-1);
    expect(recoveredInit?.state.sessionId).toBe("sess-recovered");
    expect(recoveredInit?.state.error).toBeUndefined();

    // /login slash command re-opens login prompt without calling acp.prompt.
    panel.emitMessage({ type: "send", text: "/login", attachments: [] });
    await flushMicrotasks();
    expect(acp.prompt).not.toHaveBeenCalled();
    expect(auth.getState().status).toBe("required");

    chat.dispose();
    auth.dispose();
  });
});

describe("ChatController click-to-focus URI handling and remote/send reliability", () => {
  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };

  interface DeferredPrompt {
    sessionId: string;
    blocks: ContentBlock[];
    resolve: (res: { stopReason?: string }) => void;
    reject: (err: Error) => void;
  }

  const makeHarness = (opts?: {
    initialUpdatedAt?: string;
    newSessionIds?: string[];
  }) => {
    let updateListener: ((event: AcpSessionUpdateEvent) => void) | undefined;
    let permissionListener: ((req: AcpPermissionRequest) => void) | undefined;
    let elicitationListener: ((req: AcpElicitationRequest) => void) | undefined;
    let statusListener: ((status: string, message?: string) => void) | undefined;
    const prompts: DeferredPrompt[] = [];
    const sessionIds = opts?.newSessionIds ?? ["sess-1", "sess-2", "sess-3"];
    let newCounter = 0;

    const listSessionsMock = vi.fn(async (): Promise<SessionSummary[]> => []);
    const loadSessionMock = vi.fn(async () => ({
      configOptions: [],
      modes: [],
      currentModeId: "",
    }));
    const promptMock = vi.fn(
      (sessionId: string, blocks: ContentBlock[]) =>
        new Promise<{ stopReason?: string }>((resolve, reject) => {
          prompts.push({ sessionId, blocks, resolve, reject });
        }),
    );
    const cancelMock = vi.fn();

    const acp = {
      onUpdate: (cb: (event: AcpSessionUpdateEvent) => void) => {
        updateListener = cb;
        return () => {
          updateListener = undefined;
        };
      },
      onPermission: (cb: (req: AcpPermissionRequest) => void) => {
        permissionListener = cb;
        return () => {
          permissionListener = undefined;
        };
      },
      onElicitation: (cb: (req: AcpElicitationRequest) => void) => {
        elicitationListener = cb;
        return () => {
          elicitationListener = undefined;
        };
      },
      onStatus: (cb: (status: string, message?: string) => void) => {
        statusListener = cb;
        return () => {
          statusListener = undefined;
        };
      },
      newSession: vi.fn(async () => ({
        sessionId: sessionIds[newCounter++] ?? `sess-${newCounter}`,
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      loadSession: loadSessionMock,
      listSessions: listSessionsMock,
      prompt: promptMock,
      setMode: vi.fn(async () => undefined),
      cancel: cancelMock,
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge & {
      applyServerSessions: ReturnType<typeof vi.fn>;
      setActiveSession: ReturnType<typeof vi.fn>;
      setTabStatus: ReturnType<typeof vi.fn>;
    } = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      setTabStatus: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => opts?.initialUpdatedAt),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    return {
      chat,
      acp,
      sidebar,
      prompts,
      listSessionsMock,
      loadSessionMock,
      promptMock,
      cancelMock,
      emitUpdate: (sessionId: string, update: Record<string, unknown>) =>
        updateListener?.({ sessionId, update }),
      emitPermission: (req: AcpPermissionRequest) => permissionListener?.(req),
      emitElicitation: (req: AcpElicitationRequest) =>
        elicitationListener?.(req),
      emitStatus: (status: string, message?: string) =>
        statusListener?.(status, message),
    };
  };

  beforeEach(() => {
    mocks.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("handles /focus URIs via focusSession and passes editor metadata + launchUri to sendNativeNotification", async () => {
    mocks.envState.uriScheme = "vscode-insiders";
    mocks.envState.appRoot = "/Applications/VSCode.app/Contents/Resources/app";
    mocks.readEditorNotificationMeta.mockReturnValue({
      win32AppUserModelId: "Microsoft.VisualStudioCodeInsiders",
      darwinBundleId: "com.microsoft.VSCodeInsiders",
    });

    const { chat, prompts, sidebar } = makeHarness();
    expect(chat.focusSession("missing")).toBe(false);

    await chat.openExistingSession("sess-a", "Alpha", "/repo");
    await chat.openExistingSession("sess-b", "Beta", "/repo");
    const panelA = mocks.panels[0];
    const panelB = mocks.panels[1];
    panelA.viewColumn = 1;
    panelB.viewColumn = 2;
    panelA.active = false;
    panelB.active = true;
    panelA.emitMessage({ type: "ready" });
    panelB.emitMessage({ type: "ready" });
    await flushMicrotasks();

    // Unfocused turn completion passes custom uriScheme + session + editorMeta
    mocks.windowState.focused = false;
    panelA.emitMessage({ type: "send", text: "Ping", attachments: [] });
    await flushMicrotasks();
    prompts[0].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    expect(mocks.readEditorNotificationMeta).toHaveBeenCalledWith(
      "/Applications/VSCode.app/Contents/Resources/app",
    );
    expect(mocks.sendNativeNotification).toHaveBeenCalledWith(
      "Agy Code — Done",
      "Alpha",
      {
        launchUri: "vscode-insiders://boymep.agy-code/focus?session=sess-a",
        appUserModelId: "Microsoft.VisualStudioCodeInsiders",
        darwinBundleId: "com.microsoft.VSCodeInsiders",
      },
    );

    // URI handler focuses matching session tab and clears unread
    panelA.reveal.mockClear();
    panelB.reveal.mockClear();
    expect(
      handleExtensionUri({ path: "/focus", query: "session=sess-a" }, chat),
    ).toBe(true);
    expect(panelA.reveal).toHaveBeenCalledWith(1, false);
    expect(sidebar.setActiveSession).toHaveBeenLastCalledWith("sess-a");
    expect(panelA.posted.at(-1)).toEqual({ type: "focusComposer" });

    // Missing/unknown session falls back to active/open tab
    expect(
      handleExtensionUri({ path: "/focus", query: "session=unknown" }, chat),
    ).toBe(true);
    expect(panelB.reveal).toHaveBeenCalledWith(2, false);

    // Unrelated URI path is ignored
    panelA.reveal.mockClear();
    panelB.reveal.mockClear();
    expect(handleExtensionUri({ path: "/other", query: "" }, chat)).toBe(false);
    expect(panelA.reveal).not.toHaveBeenCalled();
    expect(panelB.reveal).not.toHaveBeenCalled();

    chat.dispose();
  });

  it("streams live remote turns, allows permissions/elicitations during remote turns, and respects cancelled turns until a live user chunk", async () => {
    vi.useFakeTimers();
    const {
      chat,
      prompts,
      emitUpdate,
      emitPermission,
      emitElicitation,
      sidebar,
    } = makeHarness();

    await chat.openExistingSession("sess-1", "Remote chat", "/repo");
    const panel = mocks.panels[0];
    panel.active = false;
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();
    panel.posted.length = 0;

    // Live remote chunks arrive while tab.state.running is false
    emitUpdate("sess-1", {
      sessionUpdate: "user_message_chunk",
      content: "From phone",
    });
    emitUpdate("sess-1", {
      sessionUpdate: "agent_thought_chunk",
      content: "Thinking...",
    });
    emitUpdate("sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "t-remote",
      title: "Read file",
      status: "in_progress",
    });
    emitUpdate("sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "Working on it",
    });

    expect(
      panel.posted.some((m) => (m as { type: string }).type === "streamDelta"),
    ).toBe(true);
    expect(
      panel.posted.some((m) => (m as { type: string }).type === "thoughtDelta"),
    ).toBe(true);
    expect(
      panel.posted.some((m) => (m as { type: string }).type === "toolUpdate"),
    ).toBe(true);
    expect(sidebar.setTabStatus).toHaveBeenLastCalledWith("sess-1", "running");

    // Permission & elicitation are NOT auto-cancelled during an active remote turn
    const permResolve = vi.fn<(outcome: PermissionOutcome) => void>();
    emitPermission({
      requestId: "perm-remote",
      sessionId: "sess-1",
      title: "Run tests",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      resolve: permResolve,
    });
    await flushMicrotasks();
    expect(permResolve).not.toHaveBeenCalled();

    const elicitResolve = vi.fn<(result: ElicitationResult) => void>();
    emitElicitation({
      requestId: "elicit-remote",
      sessionId: "sess-1",
      mode: "form",
      message: "Confirm?",
      requestedSchema: { type: "object", properties: {} },
      resolve: elicitResolve,
    });
    await flushMicrotasks();
    expect(elicitResolve).not.toHaveBeenCalled();

    // Idle timer does not settle while waiting for permission/elicitation
    await vi.advanceTimersByTimeAsync(6_000);
    expect(
      panel.posted.some((m) => (m as { type: string }).type === "turnDone"),
    ).toBe(false);

    // Resolving permission + elicitation re-arms idle timer and settles cleanly after 5s
    panel.emitMessage({
      type: "resolvePermission",
      requestId: "perm-remote",
      optionId: "allow",
    });
    panel.emitMessage({
      type: "resolveElicitation",
      requestId: "elicit-remote",
      action: "decline",
    });
    await flushMicrotasks();
    expect(permResolve).toHaveBeenCalledWith({
      outcome: "selected",
      optionId: "allow",
    });
    expect(elicitResolve).toHaveBeenCalledWith({ action: "decline" });

    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(
      panel.posted.some((m) => (m as { type: string }).type === "turnDone"),
    ).toBe(true);
    expect(sidebar.setTabStatus).toHaveBeenLastCalledWith("sess-1", "unread");
    const settledState = (
      panel.posted.filter((m) => (m as { type: string }).type === "state") as Array<{
        state: ChatState;
      }>
    ).at(-1)?.state;
    expect(settledState?.messages.at(-1)?.streaming).toBe(false);
    expect(settledState?.messages.at(-1)?.text).toBe("Working on it");

    // Locally cancelled turn still drops late chunks & auto-cancels permissions
    panel.emitMessage({ type: "send", text: "Local turn", attachments: [] });
    await flushMicrotasks();
    panel.emitMessage({ type: "cancel" });
    prompts[0].resolve({ stopReason: "cancelled" });
    await flushMicrotasks();
    panel.posted.length = 0;

    emitUpdate("sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "LATE_CANCELLED_CHUNK",
    });
    expect(panel.posted).toEqual([]);

    const stalePermResolve = vi.fn<(outcome: PermissionOutcome) => void>();
    emitPermission({
      requestId: "perm-stale",
      sessionId: "sess-1",
      title: "Stale",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      resolve: stalePermResolve,
    });
    await flushMicrotasks();
    expect(stalePermResolve).toHaveBeenCalledWith({ outcome: "cancelled" });

    // A brand-new live user_message_chunk clears cancelledTurnToken
    emitUpdate("sess-1", {
      sessionUpdate: "user_message_chunk",
      content: "Fresh remote prompt",
    });
    emitUpdate("sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "Fresh remote reply",
    });
    expect(
      panel.posted.some(
        (m) =>
          (m as { type: string; delta?: string }).type === "streamDelta" &&
          (m as { delta?: string }).delta === "Fresh remote reply",
      ),
    ).toBe(true);

    chat.dispose();
  });

  it("does not drop or leave ghost user bubbles on rapid concurrent sends in interrupt mode", async () => {
    mocks.setConfigValue("queueBehavior", "interrupt");
    const { chat, prompts, promptMock } = makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    // Create a real temp file so Send 1 awaits fs.stat/readFile in buildPromptBlocks
    const dir = await mkdtemp(join(tmpdir(), "agy-rapid-send-"));
    const filePath = join(dir, "note.txt");
    await writeFile(filePath, "hello attachment", "utf8");

    try {
      // Send 1 (async attachment read) and Send 2 fired immediately back-to-back
      panel.emitMessage({
        type: "send",
        text: "First rapid",
        attachments: [{ kind: "file", name: "note.txt", path: filePath }],
      });
      panel.emitMessage({
        type: "send",
        text: "Second rapid",
        attachments: [],
      });

      // Wait for real fs I/O + dispatch lock to flush
      await new Promise((resolve) => setTimeout(resolve, 40));
      await flushMicrotasks();

      expect(promptMock).toHaveBeenCalledTimes(2);
      expect(prompts[0].blocks.some((b) => b.type === "text" && b.text === "First rapid")).toBe(
        true,
      );
      expect(prompts[1].blocks).toEqual([{ type: "text", text: "Second rapid" }]);

      prompts[0].resolve({ stopReason: "end_turn" });
      prompts[1].resolve({ stopReason: "end_turn" });
      await flushMicrotasks();

      const lastState = (
        panel.posted.filter((m) => (m as { type: string }).type === "state") as Array<{
          state: ChatState;
        }>
      ).at(-1)?.state;
      expect(
        lastState?.messages.filter((m) => m.role === "user").map((m) => m.text),
      ).toEqual(["First rapid", "Second rapid"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
      chat.dispose();
    }
  });

  it("does not let session_info_update suppress subsequent syncRemoteTabs", async () => {
    vi.useFakeTimers();
    mocks.getRemoteControlStatus.mockResolvedValue({
      running: true,
      statusText: "Running",
      dashboardUrl: "https://antigravity.google",
    });

    const { chat, emitUpdate, listSessionsMock, loadSessionMock } = makeHarness({
      initialUpdatedAt: "2026-05-01T10:00:00Z",
    });
    await flushMicrotasks();

    await chat.openExistingSession("sess-1", "Chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();
    expect(loadSessionMock).toHaveBeenCalledTimes(1);

    // session_info_update arrives with newer timestamp while messages were not synced
    emitUpdate("sess-1", {
      sessionUpdate: "session_info_update",
      updatedAt: "2026-05-01T10:05:00Z",
      title: "Updated title",
    });

    listSessionsMock.mockResolvedValueOnce([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Updated title",
        updatedAt: "2026-05-01T10:05:00Z",
      },
    ]);
    loadSessionMock.mockImplementationOnce(async () => {
      emitUpdate("sess-1", {
        sessionUpdate: "user_message_chunk",
        content: "Missed phone msg",
      });
      return { configOptions: [], modes: [], currentModeId: "" };
    });

    mocks.emitWindowFocus(true);
    await flushMicrotasks();

    expect(loadSessionMock).toHaveBeenCalledTimes(2);
    const lastState = (
      panel.posted.filter((m) => (m as { type: string }).type === "state") as Array<{
        state: ChatState;
      }>
    ).at(-1)?.state;
    expect(lastState?.messages.map((m) => m.text)).toEqual(["Missed phone msg"]);

    chat.dispose();
  });

  it("skips quiet refresh during an active remote turn and avoids local-clock skew skipping server updates", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-01T10:10:00.900Z"));
    mocks.getRemoteControlStatus.mockResolvedValue({
      running: true,
      statusText: "Running",
      dashboardUrl: "https://antigravity.google",
    });

    const { chat, prompts, emitUpdate, listSessionsMock, loadSessionMock } =
      makeHarness({
        initialUpdatedAt: "2026-05-01T10:00:00Z",
      });
    await flushMicrotasks();

    await chat.openExistingSession("sess-1", "Chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();
    expect(loadSessionMock).toHaveBeenCalledTimes(1);

    // Complete a local turn at 10:10:00.900Z (local clock ahead of server's 10:05:00Z)
    panel.emitMessage({ type: "send", text: "Local prompt", attachments: [] });
    await flushMicrotasks();
    prompts[0].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    // Server reports updatedAt behind local clock (10:05:00Z > last synced 10:00:00Z)
    listSessionsMock.mockResolvedValueOnce([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:05:00Z",
      },
    ]);
    loadSessionMock.mockImplementationOnce(async () => {
      emitUpdate("sess-1", {
        sessionUpdate: "user_message_chunk",
        content: "Local prompt",
      });
      emitUpdate("sess-1", {
        sessionUpdate: "user_message_chunk",
        content: "Same-second remote msg",
      });
      return { configOptions: [], modes: [], currentModeId: "" };
    });

    mocks.emitWindowFocus(true);
    await flushMicrotasks();
    expect(loadSessionMock).toHaveBeenCalledTimes(2);

    // While a remote turn is active, syncRemoteTabs skips quiet refresh
    emitUpdate("sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: "Streaming remotely",
    });
    listSessionsMock.mockResolvedValueOnce([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:06:00Z",
      },
    ]);
    mocks.emitWindowFocus(true);
    await flushMicrotasks();
    expect(loadSessionMock).toHaveBeenCalledTimes(2);

    chat.dispose();
  });

  it("re-probes remote control after launch and triggers sync when a hidden tab becomes visible", async () => {
    vi.useFakeTimers();
    const { chat, emitUpdate, listSessionsMock, loadSessionMock } = makeHarness({
      initialUpdatedAt: "2026-05-01T10:00:00Z",
    });
    await flushMicrotasks();

    await chat.openExistingSession("sess-1", "Chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    panel.emitViewState({ visible: false, active: false });
    await flushMicrotasks();
    expect(listSessionsMock).not.toHaveBeenCalled();

    // User starts remote control later; 30s re-probe detects it automatically
    mocks.getRemoteControlStatus.mockResolvedValue({
      running: true,
      statusText: "Running",
      dashboardUrl: "https://antigravity.google",
    });
    listSessionsMock.mockResolvedValue([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:05:00Z",
      },
    ]);

    await vi.advanceTimersByTimeAsync(30_000);
    await flushMicrotasks();
    // Tab is hidden so loadSession has not refreshed it yet
    expect(loadSessionMock).toHaveBeenCalledTimes(1);

    // Switching to the previously hidden tab triggers sync immediately
    loadSessionMock.mockImplementationOnce(async () => {
      emitUpdate("sess-1", {
        sessionUpdate: "user_message_chunk",
        content: "Arrived while hidden",
      });
      return { configOptions: [], modes: [], currentModeId: "" };
    });
    panel.emitViewState({ visible: true, active: true });
    await flushMicrotasks();

    expect(loadSessionMock).toHaveBeenCalledTimes(2);
    const lastState = (
      panel.posted.filter((m) => (m as { type: string }).type === "state") as Array<{
        state: ChatState;
      }>
    ).at(-1)?.state;
    expect(lastState?.messages.map((m) => m.text)).toEqual([
      "Arrived while hidden",
    ]);

    chat.dispose();
  });

  it("calls acp.closeSession before loadSession during quiet refresh and handles restartRemote modal messages", async () => {
    vi.useFakeTimers();
    mocks.getRemoteControlStatus.mockResolvedValue({
      running: true,
      statusText: "Running",
      dashboardUrl: "https://antigravity.google",
    });

    const callOrder: string[] = [];
    let updateListener: ((event: AcpSessionUpdateEvent) => void) | undefined;
    const closeSessionMock = vi.fn(async (sessionId: string) => {
      callOrder.push(`close:${sessionId}`);
    });
    const loadSessionMock = vi.fn(async (sessionId: string) => {
      callOrder.push(`load:${sessionId}`);
      if (callOrder.filter((c) => c.startsWith("load:")).length === 2) {
        updateListener?.({
          sessionId,
          update: {
            sessionUpdate: "user_message_chunk",
            content: "Fresh turn from disk",
          },
        });
      }
      return { configOptions: [], modes: [], currentModeId: "" };
    });
    const listSessionsMock = vi.fn(async () => [
      {
        sessionId: "sess-close",
        cwd: "/repo",
        title: "Chat",
        updatedAt: "2026-05-01T10:05:00Z",
      },
    ]);

    const acp = {
      onUpdate: (cb: (event: AcpSessionUpdateEvent) => void) => {
        updateListener = cb;
        return () => {
          updateListener = undefined;
        };
      },
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      onStatus: () => () => undefined,
      newSession: vi.fn(async () => ({
        sessionId: "sess-close",
        configOptions: [],
        modes: [],
        currentModeId: "",
      })),
      listSessions: listSessionsMock,
      loadSession: loadSessionMock,
      closeSession: closeSessionMock,
      prompt: vi.fn(async () => ({ stopReason: "end_turn" })),
      setMode: vi.fn(async () => undefined),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      setTabStatus: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => "2026-05-01T10:00:00Z"),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );
    await flushMicrotasks();

    await chat.openExistingSession("sess-close", "Chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    callOrder.length = 0;
    mocks.emitWindowFocus(true);
    await flushMicrotasks();

    expect(callOrder).toEqual(["close:sess-close", "load:sess-close"]);
    expect(closeSessionMock).toHaveBeenCalledTimes(1);

    // restartRemote posts modalData and modalError when status.error is present
    mocks.restartRemoteControl.mockResolvedValueOnce({
      running: true,
      statusText: "running (PID 4188)",
      dashboardUrl: "https://antigravity.google",
      error: "Cannot restart: 1 active turn running.",
    });
    panel.posted.length = 0;
    panel.emitMessage({ type: "restartRemote" });
    await flushMicrotasks();

    expect(mocks.restartRemoteControl).toHaveBeenCalledTimes(1);
    expect(panel.posted).toEqual([
      {
        type: "modalData",
        data: {
          kind: "remote",
          data: {
            running: true,
            statusText: "running (PID 4188)",
            dashboardUrl: "https://antigravity.google",
            error: "Cannot restart: 1 active turn running.",
          },
        },
      },
      {
        type: "modalError",
        kind: "remote",
        message: "Cannot restart: 1 active turn running.",
      },
    ]);

    chat.dispose();
  });

  it("recovers stuck running tabs on ACP error/disconnect and reloads session before next prompt", async () => {
    const {
      chat,
      prompts,
      loadSessionMock,
      promptMock,
      emitUpdate,
      emitPermission,
      emitStatus,
    } = makeHarness();

    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.emitMessage({ type: "send", text: "Long task", attachments: [] });
    await flushMicrotasks();

    emitUpdate("sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "t-stuck",
      title: "Build",
      status: "in_progress",
    });
    const permResolve = vi.fn<(outcome: PermissionOutcome) => void>();
    emitPermission({
      requestId: "perm-stuck",
      sessionId: "sess-1",
      title: "Approve build",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      resolve: permResolve,
    });
    await flushMicrotasks();

    // ACP crashes while prompt is still unresolved
    emitStatus("error", "ACP process exited unexpectedly");
    await flushMicrotasks();

    expect(permResolve).toHaveBeenCalledWith({ outcome: "cancelled" });
    const afterCrashState = (
      panel.posted.filter((m) => (m as { type: string }).type === "state") as Array<{
        state: ChatState;
      }>
    ).at(-1)?.state;
    expect(afterCrashState?.running).toBe(false);
    expect(afterCrashState?.error).toBe("ACP process exited unexpectedly");
    expect(afterCrashState?.messages.at(-1)?.tools?.[0].status).toBe("failed");
    expect(
      panel.posted.some((m) => (m as { type: string }).type === "turnDone"),
    ).toBe(true);

    // Next send reloads the session via loadSession before prompting, without duplicating replay
    loadSessionMock.mockImplementationOnce(async () => {
      emitUpdate("sess-1", {
        sessionUpdate: "user_message_chunk",
        content: "Long task",
      });
      return { configOptions: [], modes: [], currentModeId: "" };
    });

    panel.emitMessage({ type: "send", text: "Retry after crash", attachments: [] });
    await flushMicrotasks();

    expect(loadSessionMock).toHaveBeenCalledTimes(1);
    expect(loadSessionMock).toHaveBeenCalledWith("sess-1", "/repo");
    expect(promptMock).toHaveBeenCalledTimes(2);
    expect(prompts[1].blocks).toEqual([
      { type: "text", text: "Retry after crash" },
    ]);

    prompts[1].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    const recoveredState = (
      panel.posted.filter((m) => (m as { type: string }).type === "state") as Array<{
        state: ChatState;
      }>
    ).at(-1)?.state;
    // Existing user message was NOT duplicated by loadSession replay
    expect(
      recoveredState?.messages
        .filter((m) => m.role === "user")
        .map((m) => m.text),
    ).toEqual(["Long task", "Retry after crash"]);

    chat.dispose();
  });
});

describe("ChatController host-windowed history and loadOlderMessages", () => {
  beforeEach(() => {
    mocks.reset();
  });

  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };

  function makeStateWithMessages(count: number): ChatState {
    const messages: ChatMessage[] = Array.from({ length: count }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      text: `Message #${i}`,
      timestamp: 1_000 + i,
    }));
    return {
      sessionId: "sess-win",
      title: "Windowed session",
      cwd: "/repo",
      messages,
      queued: [],
      running: false,
      configOptions: [],
      modes: [],
      currentModeId: "auto",
      commands: [],
    };
  }

  it("buildWindowedState slices trailing messages without mutating input state", () => {
    expect(INITIAL_MESSAGE_WINDOW).toBe(40);
    expect(OLDER_MESSAGES_PAGE_SIZE).toBe(40);

    const short = makeStateWithMessages(12);
    const windowedShort = buildWindowedState(short, INITIAL_MESSAGE_WINDOW);
    expect(windowedShort.messages).toHaveLength(12);
    expect(windowedShort.totalMessages).toBe(12);
    expect(windowedShort.hasOlderMessages).toBe(false);

    const long = makeStateWithMessages(95);
    const windowedLong = buildWindowedState(long, INITIAL_MESSAGE_WINDOW);
    expect(long.messages).toHaveLength(95);
    expect(windowedLong.messages).toHaveLength(40);
    expect(windowedLong.messages[0].id).toBe("m-55");
    expect(windowedLong.messages[39].id).toBe("m-94");
    expect(windowedLong.totalMessages).toBe(95);
    expect(windowedLong.hasOlderMessages).toBe(true);
  });

  it("windows init to 40 messages, paginates in reverse order, and preserves expanded window across subsequent state updates", async () => {
    let updateListener: ((event: AcpSessionUpdateEvent) => void) | undefined;
    const prompts: Array<{
      resolve: (res: { stopReason?: string }) => void;
    }> = [];

    const loadSessionMock = vi.fn(async () => {
      for (let i = 0; i < 95; i += 1) {
        updateListener?.({
          sessionId: "sess-long",
          update: {
            sessionUpdate:
              i % 2 === 0 ? "user_message_chunk" : "agent_message_chunk",
            content: `History message ${i}`,
          },
        });
      }
      return { configOptions: [], modes: [], currentModeId: "auto" };
    });

    const acp = {
      onUpdate: (cb: (event: AcpSessionUpdateEvent) => void) => {
        updateListener = cb;
        return () => {
          updateListener = undefined;
        };
      },
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      onStatus: () => () => undefined,
      newSession: vi.fn(async () => ({
        sessionId: "sess-new",
        configOptions: [],
        modes: [],
        currentModeId: "auto",
      })),
      loadSession: loadSessionMock,
      listSessions: vi.fn(async () => []),
      prompt: vi.fn(
        () =>
          new Promise<{ stopReason?: string }>((resolve) => {
            prompts.push({ resolve });
          }),
      ),
      setMode: vi.fn(async () => undefined),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      setTabStatus: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    await chat.openExistingSession("sess-long", "Long history", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    const initMsg = panel.posted.find(
      (m) => (m as { type: string }).type === "init",
    ) as { type: "init"; state: ChatState } | undefined;
    expect(initMsg).toBeDefined();
    expect(initMsg!.state.messages).toHaveLength(40);
    expect(initMsg!.state.totalMessages).toBe(95);
    expect(initMsg!.state.hasOlderMessages).toBe(true);
    expect(initMsg!.state.messages[0].text).toBe("History message 55");
    expect(initMsg!.state.messages[39].text).toBe("History message 94");

    // First older page (40 messages: 15..54)
    panel.posted.length = 0;
    panel.emitMessage({
      type: "loadOlderMessages",
      beforeId: initMsg!.state.messages[0].id,
      limit: 40,
    });
    await flushMicrotasks();

    const page1 = panel.posted.find(
      (m) => (m as { type: string }).type === "olderMessages",
    ) as
      | {
          type: "olderMessages";
          messages: ChatMessage[];
          hasOlderMessages: boolean;
          totalMessages: number;
        }
      | undefined;
    expect(page1).toBeDefined();
    expect(page1!.messages).toHaveLength(40);
    expect(page1!.messages[0].text).toBe("History message 15");
    expect(page1!.messages[39].text).toBe("History message 54");
    expect(page1!.hasOlderMessages).toBe(true);
    expect(page1!.totalMessages).toBe(95);

    // Second older page (remaining 15 messages: 0..14)
    panel.posted.length = 0;
    panel.emitMessage({
      type: "loadOlderMessages",
      beforeId: page1!.messages[0].id,
    });
    await flushMicrotasks();

    const page2 = panel.posted.find(
      (m) => (m as { type: string }).type === "olderMessages",
    ) as
      | {
          type: "olderMessages";
          messages: ChatMessage[];
          hasOlderMessages: boolean;
          totalMessages: number;
        }
      | undefined;
    expect(page2).toBeDefined();
    expect(page2!.messages).toHaveLength(15);
    expect(page2!.messages[0].text).toBe("History message 0");
    expect(page2!.messages[14].text).toBe("History message 14");
    expect(page2!.hasOlderMessages).toBe(false);
    expect(page2!.totalMessages).toBe(95);

    // Subsequent send + turn completion preserves expanded window (all 97 messages)
    panel.posted.length = 0;
    panel.emitMessage({
      type: "send",
      text: "Follow-up after expanding",
      attachments: [],
    });
    await flushMicrotasks();

    updateListener?.({
      sessionId: "sess-long",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: "Expanded reply",
      },
    });
    prompts[0].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    const lastState = (
      panel.posted.filter(
        (m) => (m as { type: string }).type === "state",
      ) as Array<{ state: ChatState }>
    ).at(-1)?.state;
    expect(lastState).toBeDefined();
    expect(lastState!.messages).toHaveLength(97);
    expect(lastState!.totalMessages).toBe(97);
    expect(lastState!.hasOlderMessages).toBe(false);
    expect(lastState!.messages[0].text).toBe("History message 0");
    expect(lastState!.messages[95].text).toBe("Follow-up after expanding");
    expect(lastState!.messages[96].text).toBe("Expanded reply");

    chat.dispose();
  });

  it("falls back to visibleMessageWindow offset when beforeId is missing or regenerated and clamps limit", async () => {
    let updateListener: ((event: AcpSessionUpdateEvent) => void) | undefined;

    const acp = {
      onUpdate: (cb: (event: AcpSessionUpdateEvent) => void) => {
        updateListener = cb;
        return () => {
          updateListener = undefined;
        };
      },
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      onStatus: () => () => undefined,
      newSession: vi.fn(async () => ({
        sessionId: "sess-new",
        configOptions: [],
        modes: [],
        currentModeId: "auto",
      })),
      loadSession: vi.fn(async () => {
        for (let i = 0; i < 260; i += 1) {
          updateListener?.({
            sessionId: "sess-fallback",
            update: {
              sessionUpdate:
                i % 2 === 0 ? "user_message_chunk" : "agent_message_chunk",
              content: `Item ${i}`,
            },
          });
        }
        return { configOptions: [], modes: [], currentModeId: "auto" };
      }),
      listSessions: vi.fn(async () => []),
      prompt: vi.fn(async () => ({ stopReason: "end_turn" })),
      setMode: vi.fn(async () => undefined),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      setTabStatus: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    await chat.openExistingSession("sess-fallback", "Fallback", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();
    panel.posted.length = 0;

    // Missing/unknown beforeId falls back to total - visibleMessageWindow (260 - 40 = 220)
    // and clamps limit=999 to 200 -> slice [20, 220)
    panel.emitMessage({
      type: "loadOlderMessages",
      beforeId: "stale-uuid-after-refresh",
      limit: 999,
    });
    await flushMicrotasks();

    const page1 = panel.posted.find(
      (m) => (m as { type: string }).type === "olderMessages",
    ) as {
      type: "olderMessages";
      messages: ChatMessage[];
      hasOlderMessages: boolean;
      totalMessages: number;
    };
    expect(page1.messages).toHaveLength(200);
    expect(page1.messages[0].text).toBe("Item 20");
    expect(page1.messages[199].text).toBe("Item 219");
    expect(page1.hasOlderMessages).toBe(true);
    expect(page1.totalMessages).toBe(260);

    // Next fallback request without beforeId slices remaining [0, 20)
    panel.posted.length = 0;
    panel.emitMessage({ type: "loadOlderMessages" });
    await flushMicrotasks();

    const page2 = panel.posted.find(
      (m) => (m as { type: string }).type === "olderMessages",
    ) as {
      type: "olderMessages";
      messages: ChatMessage[];
      hasOlderMessages: boolean;
      totalMessages: number;
    };
    expect(page2.messages).toHaveLength(20);
    expect(page2.messages[0].text).toBe("Item 0");
    expect(page2.messages[19].text).toBe("Item 19");
    expect(page2.hasOlderMessages).toBe(false);
    expect(page2.totalMessages).toBe(260);

    chat.dispose();
  });

  it("restores Auto mode and config options after session/close + session/load in quiet refresh", async () => {
    mocks.getRemoteControlStatus.mockResolvedValue({
      running: true,
      statusText: "running",
      dashboardUrl: "https://antigravity.google.com",
    });

    let updateListener: ((event: AcpSessionUpdateEvent) => void) | undefined;
    let loadCount = 0;
    const setMode = vi.fn(async () => undefined);
    const setConfigOption = vi.fn(async () => [
      {
        id: "thought_level",
        name: "Thinking Level",
        category: "thought_level",
        currentValue: "high",
        options: [
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ],
      },
    ]);
    const closeSession = vi.fn(async () => undefined);

    const acp = {
      onUpdate: (cb: (event: AcpSessionUpdateEvent) => void) => {
        updateListener = cb;
        return () => {
          updateListener = undefined;
        };
      },
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      onStatus: () => () => undefined,
      newSession: vi.fn(),
      closeSession,
      loadSession: vi.fn(async () => {
        loadCount += 1;
        updateListener?.({
          sessionId: "sess-mode-restore",
          update: {
            sessionUpdate: "user_message_chunk",
            content: loadCount === 1 ? "Initial" : "From phone",
          },
        });
        return {
          sessionId: "sess-mode-restore",
          modes: [
            { id: "default", name: "Default" },
            { id: "auto", name: "Auto" },
          ],
          currentModeId: "default",
          configOptions: [
            {
              id: "thought_level",
              name: "Thinking Level",
              category: "thought_level",
              currentValue: loadCount === 1 ? "high" : "medium",
              options: [
                { value: "medium", name: "Medium" },
                { value: "high", name: "High" },
              ],
            },
          ],
        };
      }),
      listSessions: vi.fn(async () => [
        {
          sessionId: "sess-mode-restore",
          title: "Mode restore",
          cwd: "/repo",
          updatedAt:
            loadCount <= 1
              ? "2026-12-27T10:00:00.000Z"
              : "2026-12-27T10:05:00.000Z",
        },
      ]),
      prompt: vi.fn(async () => ({ stopReason: "end_turn" })),
      setMode,
      setConfigOption,
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      setTabStatus: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => "2026-12-27T10:00:00.000Z"),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    await chat.openExistingSession("sess-mode-restore", "Mode restore", "/repo");
    await flushMicrotasks();

    // Opening applied defaultMode = "auto"
    expect(setMode).toHaveBeenCalledWith("sess-mode-restore", "auto");
    setMode.mockClear();
    setConfigOption.mockClear();

    // Simulate a newer remote updatedAt and trigger quiet refresh
    (acp.listSessions as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      {
        sessionId: "sess-mode-restore",
        title: "Mode restore",
        cwd: "/repo",
        updatedAt: "2026-12-27T10:05:00.000Z",
      },
    ]);
    await (chat as unknown as { syncRemoteTabs: () => Promise<void> }).syncRemoteTabs();
    await flushMicrotasks();

    expect(closeSession).toHaveBeenCalledWith("sess-mode-restore");
    expect(setMode).toHaveBeenCalledWith("sess-mode-restore", "auto");
    expect(setConfigOption).toHaveBeenCalledWith(
      "sess-mode-restore",
      "thought_level",
      "high",
    );

    chat.dispose();
  });

  it("updates lastSyncedUpdatedAt from server after a local turn so next poll does not redundantly reload", async () => {
    mocks.getRemoteControlStatus.mockResolvedValue({
      running: true,
      statusText: "running",
      dashboardUrl: "https://antigravity.google.com",
    });

    let updateListener: ((event: AcpSessionUpdateEvent) => void) | undefined;
    let serverUpdatedAt = "2026-12-27T10:00:00.000Z";
    const closeSession = vi.fn(async () => undefined);
    const loadSession = vi.fn(async () => {
      updateListener?.({
        sessionId: "sess-baseline",
        update: { sessionUpdate: "user_message_chunk", content: "Initial" },
      });
      return {
        sessionId: "sess-baseline",
        modes: [
          { id: "default", name: "Default" },
          { id: "auto", name: "Auto" },
        ],
        currentModeId: "auto",
        configOptions: [],
      };
    });

    const acp = {
      onUpdate: (cb: (event: AcpSessionUpdateEvent) => void) => {
        updateListener = cb;
        return () => {
          updateListener = undefined;
        };
      },
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      onStatus: () => () => undefined,
      newSession: vi.fn(),
      closeSession,
      loadSession,
      listSessions: vi.fn(async () => [
        {
          sessionId: "sess-baseline",
          title: "Baseline",
          cwd: "/repo",
          updatedAt: serverUpdatedAt,
        },
      ]),
      prompt: vi.fn(async () => {
        serverUpdatedAt = "2026-12-27T10:01:00.000Z";
        updateListener?.({
          sessionId: "sess-baseline",
          update: { sessionUpdate: "agent_message_chunk", content: "Done" },
        });
        return { stopReason: "end_turn" };
      }),
      setMode: vi.fn(async () => undefined),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      setTabStatus: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => "2026-12-27T10:00:00.000Z"),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    await chat.openExistingSession("sess-baseline", "Baseline", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();
    loadSession.mockClear();
    closeSession.mockClear();

    // Send a local message in VS Code; server bumps updatedAt to 10:01
    panel.emitMessage({ type: "send", text: "Hello locally", attachments: [] });
    await flushMicrotasks();
    await flushMicrotasks();

    // Next remote poll sees 10:01 — already recorded as baseline, so NO close/load!
    await (chat as unknown as { syncRemoteTabs: () => Promise<void> }).syncRemoteTabs();
    await flushMicrotasks();
    expect(closeSession).not.toHaveBeenCalled();
    expect(loadSession).not.toHaveBeenCalled();

    // A later message from phone bumps updatedAt to 10:02 — SHOULD trigger refresh!
    serverUpdatedAt = "2026-12-27T10:02:00.000Z";
    await (chat as unknown as { syncRemoteTabs: () => Promise<void> }).syncRemoteTabs();
    await flushMicrotasks();
    expect(closeSession).toHaveBeenCalledWith("sess-baseline");
    expect(loadSession).toHaveBeenCalledTimes(1);

    chat.dispose();
  });

  it("openPathExternally uses PowerShell Start-Process via env var on win32 and vscode.env.openExternal elsewhere", async () => {
    const winPath = "C:\\Users\\panov\\Видео и отчёты\\test (1) & demo.mp4";
    const execFileFn = vi.fn(
      (
        _file: string,
        _args: string[],
        _opts: { env?: NodeJS.ProcessEnv; timeout?: number; windowsHide?: boolean },
        cb: (err: Error | null, stdout?: string, stderr?: string) => void,
      ) => {
        cb(null, "", "");
      },
    );

    const winOpened = await openPathExternally(winPath, {
      platform: "win32",
      execFileFn,
    });
    expect(winOpened).toBe(true);
    expect(execFileFn).toHaveBeenCalledTimes(1);
    const [file, args, opts] = execFileFn.mock.calls[0];
    expect(file).toBe("powershell.exe");
    expect(args).toContain("Start-Process -FilePath $env:AGY_OPEN_PATH");
    expect(opts.env?.AGY_OPEN_PATH).toBe(winPath);
    expect(opts.windowsHide).toBe(true);

    // Windows error propagation surfaces stderr cleanly
    const failingExec = vi.fn(
      (
        _file: string,
        _args: string[],
        _opts: { env?: NodeJS.ProcessEnv; timeout?: number; windowsHide?: boolean },
        cb: (err: Error | null, stdout?: string, stderr?: string) => void,
      ) => {
        cb(new Error("exit 1"), "", "No application associated\n");
      },
    );
    await expect(
      openPathExternally(winPath, { platform: "win32", execFileFn: failingExec }),
    ).rejects.toThrow("No application associated");

    // Non-Windows delegates to vscode.env.openExternal(vscode.Uri.file(...))
    const openExternalFn = vi.fn(async (_uri: vscode.Uri) => true);
    const macOpened = await openPathExternally("/Users/alice/demo.mp4", {
      platform: "darwin",
      openExternalFn,
    });
    expect(macOpened).toBe(true);
    expect(openExternalFn).toHaveBeenCalledTimes(1);
    expect(openExternalFn.mock.calls[0][0].fsPath).toBe(
      "/Users/alice/demo.mp4",
    );
  });
});

describe("ChatController thought timing and turn usage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-02T12:00:00.000Z"));
    mocks.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };

  function createTimingHarness() {
    let updateListener: ((event: AcpSessionUpdateEvent) => void) | undefined;
    let statusListener: ((status: string, message?: string) => void) | undefined;
    const prompts: Array<{
      resolve: (value: { stopReason?: string; usage?: TurnUsage }) => void;
      reject: (err: Error) => void;
    }> = [];

    const loadSessionMock = vi.fn(async () => ({
      configOptions: [],
      modes: [],
      currentModeId: "auto",
    }));

    const acp = {
      onUpdate: (cb: (event: AcpSessionUpdateEvent) => void) => {
        updateListener = cb;
        return () => {
          updateListener = undefined;
        };
      },
      onPermission: () => () => undefined,
      onElicitation: () => () => undefined,
      onStatus: (cb: (status: string, message?: string) => void) => {
        statusListener = cb;
        return () => {
          statusListener = undefined;
        };
      },
      newSession: vi.fn(async () => ({
        sessionId: "sess-timing",
        configOptions: [],
        modes: [],
        currentModeId: "auto",
      })),
      loadSession: loadSessionMock,
      listSessions: vi.fn(async () => []),
      prompt: vi.fn(
        () =>
          new Promise<{ stopReason?: string; usage?: TurnUsage }>(
            (resolve, reject) => {
              prompts.push({ resolve, reject });
            },
          ),
      ),
      setMode: vi.fn(async () => undefined),
      cancel: vi.fn(),
    } as unknown as AcpClient;

    const sidebar: ChatSidebarBridge = {
      upsertSession: vi.fn(),
      markDraft: vi.fn(),
      discardSession: vi.fn(),
      updateSessionTitle: vi.fn(),
      touchSession: vi.fn(),
      setActiveSession: vi.fn(),
      setRunning: vi.fn(),
      setTabStatus: vi.fn(),
      getCustomTitle: vi.fn(() => undefined),
      getSessionUpdatedAt: vi.fn(() => undefined),
      applyServerSessions: vi.fn(),
    };

    const chat = new ChatController(
      { fsPath: "/ext" } as vscode.Uri,
      acp,
      new DiffContentProvider(),
      sidebar,
    );

    return {
      chat,
      acp,
      loadSessionMock,
      prompts,
      emitUpdate: (event: AcpSessionUpdateEvent) => updateListener?.(event),
      emitStatus: (status: string, message?: string) =>
        statusListener?.(status, message),
    };
  }

  it("tracks per-thought startedAt/durationMs across live updates and propagates turn usage", async () => {
    const { chat, prompts, emitUpdate } = createTimingHarness();
    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.posted.length = 0;
    panel.emitMessage({ type: "send", text: "Solve this", attachments: [] });
    await flushMicrotasks();
    expect(prompts).toHaveLength(1);

    const t0 = Date.now();
    emitUpdate({
      sessionId: "sess-timing",
      update: { sessionUpdate: "agent_thought_chunk", content: "First " },
    });

    const thoughtDelta1 = panel.posted.find(
      (m) => (m as { type: string }).type === "thoughtDelta",
    ) as
      | { type: "thoughtDelta"; messageId: string; delta: string; timestamp?: number }
      | undefined;
    expect(thoughtDelta1?.delta).toBe("First ");
    expect(thoughtDelta1?.timestamp).toBe(t0);

    vi.advanceTimersByTime(1500);
    emitUpdate({
      sessionId: "sess-timing",
      update: { sessionUpdate: "agent_thought_chunk", content: "thought" },
    });

    vi.advanceTimersByTime(1000);
    emitUpdate({
      sessionId: "sess-timing",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "Read file",
        status: "completed",
      },
    });

    vi.advanceTimersByTime(500);
    const tSecondThought = Date.now();
    emitUpdate({
      sessionId: "sess-timing",
      update: { sessionUpdate: "agent_thought_chunk", content: "Second thought" },
    });

    vi.advanceTimersByTime(1200);
    emitUpdate({
      sessionId: "sess-timing",
      update: { sessionUpdate: "agent_message_chunk", content: "Here is the answer." },
    });

    vi.advanceTimersByTime(300);
    const tThirdThought = Date.now();
    emitUpdate({
      sessionId: "sess-timing",
      update: { sessionUpdate: "agent_thought_chunk", content: "Closing thought" },
    });

    vi.advanceTimersByTime(800);
    const usage: TurnUsage = {
      inputTokens: 1200,
      outputTokens: 340,
      thoughtTokens: 180,
      cachedReadTokens: 600,
      totalTokens: 1720,
    };
    prompts[0].resolve({ stopReason: "end_turn", usage });
    await flushMicrotasks();

    const turnDone = panel.posted.find(
      (m) => (m as { type: string }).type === "turnDone",
    ) as
      | {
          type: "turnDone";
          messageId?: string;
          stopReason?: string;
          usage?: TurnUsage;
        }
      | undefined;
    expect(turnDone?.stopReason).toBe("end_turn");
    expect(turnDone?.usage).toEqual(usage);

    const statePosts = panel.posted.filter(
      (m) => (m as { type: string }).type === "state",
    ) as Array<{ type: "state"; state: ChatState }>;
    const finalState = statePosts.at(-1)?.state;
    const assistant = finalState?.messages.find((m) => m.role === "assistant");
    expect(assistant?.turnUsage).toEqual(usage);
    expect(assistant?.parts).toEqual([
      {
        type: "thought",
        text: "First thought",
        startedAt: t0,
        durationMs: 2500,
      },
      { type: "tool", toolCallId: "tool-1" },
      {
        type: "thought",
        text: "Second thought",
        startedAt: tSecondThought,
        durationMs: 1200,
      },
      { type: "text", text: "Here is the answer." },
      {
        type: "thought",
        text: "Closing thought",
        startedAt: tThirdThought,
        durationMs: 800,
      },
    ]);

    chat.dispose();
  });

  it("does not attach synthetic thought timings during session/load replay", async () => {
    const { chat, loadSessionMock, emitUpdate } = createTimingHarness();
    loadSessionMock.mockImplementationOnce(async () => {
      emitUpdate({
        sessionId: "sess-replayed",
        update: { sessionUpdate: "user_message_chunk", content: "Old prompt" },
      });
      emitUpdate({
        sessionId: "sess-replayed",
        update: { sessionUpdate: "agent_thought_chunk", content: "Old thought" },
      });
      emitUpdate({
        sessionId: "sess-replayed",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "t-old",
          title: "Read",
          status: "completed",
        },
      });
      emitUpdate({
        sessionId: "sess-replayed",
        update: { sessionUpdate: "agent_message_chunk", content: "Old reply" },
      });
      return { configOptions: [], modes: [], currentModeId: "auto" };
    });

    await chat.openExistingSession("sess-replayed", "Old chat", "/repo");
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    const initMsg = panel.posted.find(
      (m) => (m as { type: string }).type === "init",
    ) as { type: "init"; state: ChatState } | undefined;
    const assistant = initMsg?.state.messages.find((m) => m.role === "assistant");
    expect(assistant?.parts).toEqual([
      { type: "thought", text: "Old thought" },
      { type: "tool", toolCallId: "t-old" },
      { type: "text", text: "Old reply" },
    ]);
    expect(assistant?.turnUsage).toBeUndefined();

    chat.dispose();
  });

  it("freezes active thought duration on cancel and on error mid-thought", async () => {
    const { chat, prompts, emitUpdate } = createTimingHarness();
    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    // 1. Cancel mid-thought
    panel.posted.length = 0;
    panel.emitMessage({ type: "send", text: "Cancel me", attachments: [] });
    await flushMicrotasks();
    const cancelThoughtStart = Date.now();
    emitUpdate({
      sessionId: "sess-timing",
      update: { sessionUpdate: "agent_thought_chunk", content: "Working..." },
    });
    vi.advanceTimersByTime(900);
    panel.emitMessage({ type: "cancel" });
    await flushMicrotasks();

    const afterCancelState = (
      panel.posted.filter((m) => (m as { type: string }).type === "state") as Array<{
        type: "state";
        state: ChatState;
      }>
    ).at(-1)?.state;
    const cancelledAssistant = afterCancelState?.messages.find(
      (m) => m.role === "assistant",
    );
    expect(cancelledAssistant?.parts).toEqual([
      {
        type: "thought",
        text: "Working...",
        startedAt: cancelThoughtStart,
        durationMs: 900,
      },
    ]);

    // Drain cancelled prompt before starting next turn
    prompts[0].resolve({ stopReason: "cancelled" });
    await flushMicrotasks();

    // 2. Error mid-thought
    panel.posted.length = 0;
    panel.emitMessage({ type: "send", text: "Fail me", attachments: [] });
    await flushMicrotasks();
    const errorThoughtStart = Date.now();
    emitUpdate({
      sessionId: "sess-timing",
      update: { sessionUpdate: "agent_thought_chunk", content: "About to fail" },
    });
    vi.advanceTimersByTime(700);
    prompts[1].reject(new Error("Upstream boom"));
    await flushMicrotasks();

    const afterErrorState = (
      panel.posted.filter((m) => (m as { type: string }).type === "state") as Array<{
        type: "state";
        state: ChatState;
      }>
    ).at(-1)?.state;
    const failedAssistant = afterErrorState?.messages
      .filter((m) => m.role === "assistant")
      .at(-1);
    expect(failedAssistant?.parts).toEqual([
      {
        type: "thought",
        text: "About to fail",
        startedAt: errorThoughtStart,
        durationMs: 700,
      },
    ]);

    chat.dispose();
  });

  it("keeps active thought running across tool_call_update for an existing tool and forwards timestamps", async () => {
    const { chat, prompts, emitUpdate } = createTimingHarness();
    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.posted.length = 0;
    panel.emitMessage({ type: "send", text: "Run tool", attachments: [] });
    await flushMicrotasks();

    const tToolStart = Date.now();
    emitUpdate({
      sessionId: "sess-timing",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "Long tool",
        status: "in_progress",
      },
    });

    vi.advanceTimersByTime(400);
    const tThoughtStart = Date.now();
    emitUpdate({
      sessionId: "sess-timing",
      update: { sessionUpdate: "agent_thought_chunk", content: "Still thinking" },
    });

    // Updating the already-existing tool mid-thought must NOT freeze the active thought.
    vi.advanceTimersByTime(600);
    const tToolUpdate = Date.now();
    emitUpdate({
      sessionId: "sess-timing",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-1",
        status: "completed",
      },
    });

    vi.advanceTimersByTime(500);
    const tText = Date.now();
    emitUpdate({
      sessionId: "sess-timing",
      update: { sessionUpdate: "agent_message_chunk", content: "Done." },
    });

    prompts[0].resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    const toolUpdates = panel.posted.filter(
      (m) => (m as { type: string }).type === "toolUpdate",
    ) as Array<{ type: "toolUpdate"; messageId: string; timestamp?: number }>;
    expect(toolUpdates.map((m) => m.timestamp)).toEqual([tToolStart, tToolUpdate]);

    const streamDelta = panel.posted.find(
      (m) => (m as { type: string }).type === "streamDelta",
    ) as { type: "streamDelta"; messageId: string; delta: string; timestamp?: number } | undefined;
    expect(streamDelta?.timestamp).toBe(tText);

    const finalState = (
      panel.posted.filter((m) => (m as { type: string }).type === "state") as Array<{
        type: "state";
        state: ChatState;
      }>
    ).at(-1)?.state;
    const assistant = finalState?.messages.find((m) => m.role === "assistant");
    expect(assistant?.parts).toEqual([
      { type: "tool", toolCallId: "tool-1" },
      {
        type: "thought",
        text: "Still thinking",
        startedAt: tThoughtStart,
        durationMs: 1100,
      },
      { type: "text", text: "Done." },
    ]);

    chat.dispose();
  });

  it("freezes active thought duration when ACP disconnects mid-thought", async () => {
    const { chat, emitUpdate, emitStatus } = createTimingHarness();
    await chat.openNewSession();
    const panel = mocks.panels[0];
    panel.emitMessage({ type: "ready" });
    await flushMicrotasks();

    panel.posted.length = 0;
    panel.emitMessage({ type: "send", text: "Disconnect me", attachments: [] });
    await flushMicrotasks();

    const thoughtStart = Date.now();
    emitUpdate({
      sessionId: "sess-timing",
      update: { sessionUpdate: "agent_thought_chunk", content: "Mid-thought" },
    });

    vi.advanceTimersByTime(850);
    emitStatus("disconnected", "Connection lost");
    await flushMicrotasks();

    const afterDisconnectState = (
      panel.posted.filter((m) => (m as { type: string }).type === "state") as Array<{
        type: "state";
        state: ChatState;
      }>
    ).at(-1)?.state;
    const assistant = afterDisconnectState?.messages.find(
      (m) => m.role === "assistant",
    );
    expect(assistant?.parts).toEqual([
      {
        type: "thought",
        text: "Mid-thought",
        startedAt: thoughtStart,
        durationMs: 850,
      },
    ]);

    chat.dispose();
  });
});
