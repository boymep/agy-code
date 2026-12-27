import * as vscode from "vscode";
import { AcpClient } from "./acp";
import { AuthManager } from "./auth";
import { ChatController, DIFF_SCHEME, DiffContentProvider } from "./chat";
import { buildAgyEnv, DEFAULT_NO_PROXY, resolveAgyBinary } from "./proxy";
import { SessionStore, SidebarProvider } from "./sessions";

interface AgyConfig {
  binaryPath: string;
  proxyEnvPath: string;
  useProxy: boolean;
  noProxy: string;
  maskSensitiveData: boolean;
}

let acpClient: AcpClient | undefined;

function readConfig(): AgyConfig {
  const cfg = vscode.workspace.getConfiguration("agyCode");
  return {
    binaryPath: resolveAgyBinary(cfg.get<string>("binaryPath", "")),
    proxyEnvPath: cfg.get<string>("proxyEnvPath", ""),
    useProxy: cfg.get<boolean>("useProxy", false),
    noProxy: cfg.get<string>("noProxy", DEFAULT_NO_PROXY),
    maskSensitiveData: cfg.get<boolean>("maskSensitiveData", false),
  };
}

export function handleExtensionUri(
  uri: Pick<vscode.Uri, "path" | "query">,
  chat: Pick<ChatController, "focusSession">,
): boolean {
  if (uri.path !== "/focus" && !uri.path.startsWith("/focus/")) {
    return false;
  }
  const params = new URLSearchParams(uri.query);
  const sessionId = params.get("session")?.trim();
  return chat.focusSession(sessionId || undefined);
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Agy Code");
  const acp = new AcpClient({
    getBinaryPath: () => readConfig().binaryPath,
    getEnv: () => {
      const cfg = readConfig();
      return buildAgyEnv({
        useProxy: cfg.useProxy,
        proxyEnvPath: cfg.proxyEnvPath,
        noProxy: cfg.noProxy,
        warn: (message) => output.appendLine(`[warn] ${message}`),
      });
    },
    log: (line) => output.appendLine(line),
    shouldMaskSensitive: () => readConfig().maskSensitiveData,
  });
  acpClient = acp;

  const diffProvider = new DiffContentProvider();
  const store = new SessionStore(context.globalState);
  let chat: ChatController;

  const restartServer = async (): Promise<void> => {
    await acp.restart();
    await sidebar.refresh();
  };

  const auth = new AuthManager({
    getBinaryPath: () => readConfig().binaryPath,
    buildEnv: () => {
      const cfg = readConfig();
      return buildAgyEnv({
        useProxy: cfg.useProxy,
        proxyEnvPath: cfg.proxyEnvPath,
        noProxy: cfg.noProxy,
        warn: (message) => output.appendLine(`[warn] ${message}`),
      });
    },
    log: (line) => output.appendLine(`[auth] ${line}`),
    onAuthenticated: async () => {
      await restartServer();
      await chat.handleAuthRecovered();
    },
  });

  const sidebar = new SidebarProvider(
    context.extensionUri,
    acp,
    store,
    {
      openNewSession: () => chat.openNewSession(),
      openSession: (sessionId, title, cwd) =>
        chat.openExistingSession(sessionId, title, cwd),
      restartServer,
      openLogin: () => chat.openLoginPrompt(),
      onSessionRenamed: (sessionId, title) => chat.renameTab(sessionId, title),
      onSessionDeleted: (sessionId) => chat.closeTab(sessionId),
    },
    output,
    auth,
  );

  chat = new ChatController(
    context.extensionUri,
    acp,
    diffProvider,
    sidebar,
    output,
    restartServer,
    context.workspaceState,
    auth,
  );

  const unsubStatus = acp.onStatus((status, message) => {
    sidebar.postStatus(status, message);
  });

  context.subscriptions.push(
    output,
    auth,
    sidebar,
    chat,
    { dispose: unsubStatus },
    { dispose: () => acp.dispose() },
    vscode.workspace.registerTextDocumentContentProvider(
      DIFF_SCHEME,
      diffProvider,
    ),
    vscode.window.registerUriHandler({
      handleUri(uri: vscode.Uri) {
        handleExtensionUri(uri, chat);
      },
    }),
    vscode.window.registerWebviewViewProvider("agyCode.sessions", sidebar, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewPanelSerializer("agyCode.chat", {
      deserializeWebviewPanel: (panel, state) =>
        chat.deserializePanel(panel, state),
    }),
    vscode.commands.registerCommand("agyCode.newSession", () =>
      chat.openNewSession(),
    ),
    vscode.commands.registerCommand("agyCode.toggleFocus", () =>
      chat.toggleFocus(),
    ),
    vscode.commands.registerCommand("agyCode.refreshSessions", () =>
      sidebar.refresh(),
    ),
    vscode.commands.registerCommand("agyCode.restartServer", restartServer),
    vscode.commands.registerCommand("agyCode.signIn", () =>
      chat.openLoginPrompt(),
    ),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void sidebar.refresh();
    }),
    vscode.window.onDidChangeWindowState((event) => {
      if (event.focused) {
        sidebar.syncFromStorage();
        chat.syncTabTitles();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("agyCode")) {
        output.appendLine(
          "Agy Code configuration changed. Run 'Agy Code: Restart ACP Server' to apply server changes.",
        );
      }
    }),
  );

  chat.recoverOrphanedTabs();
}

export function deactivate(): void {
  acpClient?.dispose();
  acpClient = undefined;
}
