import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import * as vscode from "vscode";
import { isAuthRequiredError, type AcpClient } from "./acp";
import type { AuthManager } from "./auth";
import { normalizeAcpCwd } from "./proxy";
import { fetchQuota } from "./quota";
import type {
  HostToSidebarMessage,
  QuotaGroup,
  ServerStatus,
  SessionSummary,
  SessionTabStatus,
  SidebarSession,
  SidebarToHostMessage,
} from "./types";

const STORAGE_KEY = "agyCode.sessionMeta.v1";
const TITLES_STORAGE_KEY = "agyCode.sessionTitles.v1";
const PINNED_STORAGE_KEY = "agyCode.sessionPinned.v1";
const QUOTA_TTL_MS = 30_000;

interface PersistedMeta {
  archived: string[];
  deleted: string[];
  titles?: Record<string, string>;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  entry: "chat" | "sidebar",
  title: string,
): string {
  const nonce = randomBytes(16).toString("hex");
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "webview", `${entry}.js`),
  );
  const styleUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "webview", `${entry}.css`),
  );
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} https: data: blob:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join("; ");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function normalizePath(targetPath: string, platform: NodeJS.Platform): string {
  const normalized = normalizeAcpCwd(targetPath, platform);
  const resolved =
    platform === "win32"
      ? win32.resolve(normalized)
      : posix.resolve(normalized);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function matchesSessionCwd(
  sessionCwd: string,
  workspaceCwd: string | undefined,
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const normalizedHome = normalizePath(homeDir, platform);
  if (
    !workspaceCwd ||
    normalizePath(workspaceCwd, platform) === normalizedHome
  ) {
    return !sessionCwd || normalizePath(sessionCwd, platform) === normalizedHome;
  }
  if (!sessionCwd) {
    return false;
  }
  return (
    normalizePath(sessionCwd, platform) ===
    normalizePath(workspaceCwd, platform)
  );
}

export function getWorkspaceCwd(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

export class SessionStore {
  private readonly storage: vscode.Memento;

  constructor(storage: vscode.Memento) {
    this.storage = storage;
  }

  archive(sessionId: string): Thenable<void> | void {
    const writes: Array<Thenable<void>> = [];
    const meta = this.readMeta();
    if (!meta.archived.includes(sessionId)) {
      meta.archived.push(sessionId);
      writes.push(this.writeMeta(meta));
    }
    const unpinWrite = this.unpin(sessionId);
    if (unpinWrite) {
      writes.push(unpinWrite);
    }
    if (writes.length === 1) {
      return writes[0];
    }
    if (writes.length > 1) {
      return Promise.all(writes).then(() => undefined);
    }
  }

  unarchive(sessionId: string): Thenable<void> | void {
    const meta = this.readMeta();
    const next = meta.archived.filter((id) => id !== sessionId);
    if (next.length !== meta.archived.length) {
      meta.archived = next;
      return this.writeMeta(meta);
    }
  }

  isArchived(sessionId: string): boolean {
    return this.readMeta().archived.includes(sessionId);
  }

  pin(sessionId: string): Thenable<void> | void {
    if (this.isArchived(sessionId) || this.isDeleted(sessionId)) {
      return;
    }
    const pinned = this.readPinned();
    if (!pinned.includes(sessionId)) {
      pinned.push(sessionId);
      return this.storage.update(PINNED_STORAGE_KEY, pinned);
    }
  }

  unpin(sessionId: string): Thenable<void> | void {
    const pinned = this.readPinned();
    const next = pinned.filter((id) => id !== sessionId);
    if (next.length !== pinned.length) {
      return this.storage.update(PINNED_STORAGE_KEY, next);
    }
  }

  isPinned(sessionId: string): boolean {
    return this.readPinned().includes(sessionId);
  }

  delete(sessionId: string): Thenable<void> | void {
    const meta = this.readMeta();
    if (!meta.deleted.includes(sessionId)) {
      meta.deleted.push(sessionId);
    }
    meta.archived = meta.archived.filter((id) => id !== sessionId);
    if (meta.titles && Object.hasOwn(meta.titles, sessionId)) {
      delete meta.titles[sessionId];
    }
    const writes: Array<Thenable<void>> = [this.writeMeta(meta)];
    const titles = this.readTitles();
    if (Object.hasOwn(titles, sessionId)) {
      delete titles[sessionId];
      writes.push(this.storage.update(TITLES_STORAGE_KEY, titles));
    }
    const unpinWrite = this.unpin(sessionId);
    if (unpinWrite) {
      writes.push(unpinWrite);
    }
    if (writes.length === 1) {
      return writes[0];
    }
    return Promise.all(writes).then(() => undefined);
  }

  isDeleted(sessionId: string): boolean {
    return this.readMeta().deleted.includes(sessionId);
  }

  rename(sessionId: string, title: string): Thenable<void> | void {
    const trimmed = title.trim();
    if (!trimmed) {
      return;
    }
    const titles = this.readTitles();
    titles[sessionId] = trimmed;
    return this.storage.update(TITLES_STORAGE_KEY, titles);
  }

  getTitle(sessionId: string): string | undefined {
    const titles = this.readTitles();
    if (Object.hasOwn(titles, sessionId)) {
      return titles[sessionId];
    }
    const legacy = this.readMeta().titles;
    return legacy && Object.hasOwn(legacy, sessionId)
      ? legacy[sessionId]
      : undefined;
  }

  private readMeta(): PersistedMeta {
    const saved = this.storage.get<Partial<PersistedMeta>>(STORAGE_KEY);
    return {
      archived: Array.isArray(saved?.archived) ? [...saved.archived] : [],
      deleted: Array.isArray(saved?.deleted) ? [...saved.deleted] : [],
      titles:
        saved?.titles && typeof saved.titles === "object"
          ? { ...saved.titles }
          : undefined,
    };
  }

  private writeMeta(meta: PersistedMeta): Thenable<void> {
    const payload: PersistedMeta = {
      archived: meta.archived,
      deleted: meta.deleted,
    };
    if (meta.titles && Object.keys(meta.titles).length > 0) {
      payload.titles = meta.titles;
    }
    return this.storage.update(STORAGE_KEY, payload);
  }

  private readTitles(): Record<string, string> {
    const saved = this.storage.get<Record<string, string>>(TITLES_STORAGE_KEY);
    return saved && typeof saved === "object" ? { ...saved } : {};
  }

  private readPinned(): string[] {
    const saved = this.storage.get<unknown>(PINNED_STORAGE_KEY);
    return Array.isArray(saved)
      ? saved.filter((id): id is string => typeof id === "string")
      : [];
  }
}

export interface SidebarActions {
  openNewSession: () => void | Promise<void>;
  openSession: (sessionId: string, title?: string, cwd?: string) => void | Promise<void>;
  restartServer: () => void | Promise<void>;
  openLogin?: () => void | Promise<void>;
  onSessionRenamed?: (sessionId: string, title: string) => void;
  onSessionDeleted?: (sessionId: string) => void;
}

export class SidebarProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  private readonly extensionUri: vscode.Uri;
  private readonly acp: AcpClient;
  private readonly store: SessionStore;
  private readonly actions: SidebarActions;
  private readonly output?: vscode.OutputChannel;
  private readonly auth?: AuthManager;
  private unsubAuth?: () => void;
  private view?: vscode.WebviewView;
  private serverSessions: SessionSummary[] = [];
  private readonly localSessions = new Map<string, SessionSummary>();
  private readonly runningIds = new Set<string>();
  private readonly tabStatuses = new Map<string, SessionTabStatus>();
  private readonly draftIds = new Set<string>();
  private activeSessionId?: string;
  private hasLoaded = false;
  private sessionsLoading = false;
  private lastStatus: ServerStatus = "idle";
  private lastStatusMessage?: string;
  private quotaGroups: QuotaGroup[] = [];
  private quotaLoading = false;
  private lastQuotaFetchAt = 0;
  private lastQuotaError?: string;
  private quotaRequestId = 0;
  private quotaAbortController?: AbortController;

  constructor(
    extensionUri: vscode.Uri,
    acp: AcpClient,
    store: SessionStore,
    actions: SidebarActions,
    output?: vscode.OutputChannel,
    auth?: AuthManager,
  ) {
    this.extensionUri = extensionUri;
    this.acp = acp;
    this.store = store;
    this.actions = actions;
    this.output = output;
    this.auth = auth;
    if (this.auth) {
      this.unsubAuth = this.auth.onDidChangeState((authState) => {
        this.post({ type: "authState", auth: authState });
      });
    }
  }

  dispose(): void {
    this.quotaRequestId += 1;
    this.quotaAbortController?.abort();
    this.quotaAbortController = undefined;
    this.quotaLoading = false;
    this.unsubAuth?.();
    this.unsubAuth = undefined;
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
        vscode.Uri.joinPath(this.extensionUri, "media"),
      ],
    };
    webviewView.webview.html = buildWebviewHtml(
      webviewView.webview,
      this.extensionUri,
      "sidebar",
      "Agy Code Sessions",
    );
    webviewView.webview.onDidReceiveMessage((msg: SidebarToHostMessage) => {
      void this.handleMessage(msg);
    });
    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });
  }

  async refresh(forceQuota = true): Promise<void> {
    void this.refreshQuota(forceQuota);
    const cwd = getWorkspaceCwd() ?? homedir();
    this.sessionsLoading = true;
    this.postSessions();
    try {
      const list = await this.acp.listSessions(cwd);
      this.serverSessions = list;
      for (const item of list) {
        this.localSessions.delete(item.sessionId);
      }
      this.hasLoaded = true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (this.auth && isAuthRequiredError(err)) {
        this.auth.markRequired(message);
        this.post({ type: "authState", auth: this.auth.getState() });
      } else {
        this.post({ type: "error", message });
      }
    } finally {
      this.sessionsLoading = false;
      this.postSessions();
    }
  }

  async refreshQuota(force = false): Promise<void> {
    if (!force) {
      if (this.quotaLoading) {
        return;
      }
      if (
        this.quotaGroups.length > 0 &&
        !this.lastQuotaError &&
        Date.now() - this.lastQuotaFetchAt < QUOTA_TTL_MS
      ) {
        return;
      }
    } else {
      this.quotaAbortController?.abort();
    }

    const requestId = ++this.quotaRequestId;
    const controller = new AbortController();
    this.quotaAbortController = controller;
    this.quotaLoading = true;
    this.lastQuotaError = undefined;
    this.post({
      type: "quota",
      groups: this.quotaGroups,
      loading: true,
    });
    try {
      const groups = await fetchQuota(this.output, controller.signal);
      if (requestId !== this.quotaRequestId) {
        return;
      }
      this.quotaGroups = groups;
      this.lastQuotaFetchAt = Date.now();
      this.lastQuotaError = undefined;
      this.quotaLoading = false;
      this.quotaAbortController = undefined;
      this.post({
        type: "quota",
        groups: this.quotaGroups,
        loading: false,
      });
    } catch (err) {
      if (requestId !== this.quotaRequestId) {
        return;
      }
      this.quotaLoading = false;
      this.quotaAbortController = undefined;
      const error = err instanceof Error ? err.message : String(err);
      this.lastQuotaError = error;
      this.post({
        type: "quota",
        groups: this.quotaGroups,
        loading: false,
        error,
      });
    }
  }

  upsertSession(summary: SessionSummary): void {
    this.draftIds.delete(summary.sessionId);
    const existingIndex = this.serverSessions.findIndex(
      (item) => item.sessionId === summary.sessionId,
    );
    if (existingIndex >= 0) {
      this.serverSessions[existingIndex] = {
        ...this.serverSessions[existingIndex],
        ...summary,
      };
    } else {
      this.localSessions.set(summary.sessionId, summary);
    }
    this.postSessions();
  }

  markDraft(sessionId: string): void {
    this.draftIds.add(sessionId);
    this.postSessions();
  }

  discardSession(sessionId: string): void {
    this.draftIds.delete(sessionId);
    void this.store.delete(sessionId);
    this.localSessions.delete(sessionId);
    this.serverSessions = this.serverSessions.filter(
      (item) => item.sessionId !== sessionId,
    );
    this.runningIds.delete(sessionId);
    this.tabStatuses.delete(sessionId);
    if (this.activeSessionId === sessionId) {
      this.activeSessionId = undefined;
    }
    this.postSessions();
  }

  updateSessionTitle(sessionId: string, title: string): void {
    const trimmed = title.trim();
    if (!trimmed) {
      return;
    }
    const serverItem = this.serverSessions.find((s) => s.sessionId === sessionId);
    if (serverItem) {
      serverItem.title = trimmed;
      serverItem.updatedAt = new Date().toISOString();
    }
    const localItem = this.localSessions.get(sessionId);
    if (localItem) {
      localItem.title = trimmed;
      localItem.updatedAt = new Date().toISOString();
    }
    this.postSessions();
  }

  touchSession(sessionId: string): void {
    const now = new Date().toISOString();
    const serverItem = this.serverSessions.find((s) => s.sessionId === sessionId);
    if (serverItem) {
      serverItem.updatedAt = now;
    }
    const localItem = this.localSessions.get(sessionId);
    if (localItem) {
      localItem.updatedAt = now;
    }
    this.postSessions();
    void this.refreshQuota(false);
  }

  setActiveSession(sessionId?: string): void {
    if (this.activeSessionId === sessionId) {
      return;
    }
    this.activeSessionId = sessionId;
    this.postSessions();
  }

  setRunning(sessionId: string, running: boolean): void {
    if (running) {
      this.runningIds.add(sessionId);
    } else {
      this.runningIds.delete(sessionId);
    }
    this.postSessions();
  }

  setTabStatus(sessionId: string, status: SessionTabStatus | null): void {
    if (!sessionId || sessionId.startsWith("pending-")) {
      return;
    }
    if (status === null) {
      if (this.tabStatuses.delete(sessionId)) {
        this.postSessions();
      }
      return;
    }
    if (this.tabStatuses.get(sessionId) === status) {
      return;
    }
    this.tabStatuses.set(sessionId, status);
    this.postSessions();
  }

  postStatus(status: ServerStatus, message?: string): void {
    this.lastStatus = status;
    this.lastStatusMessage = message;
    this.post({ type: "status", status, message });
  }

  applyServerSessions(sessions: SessionSummary[]): void {
    this.serverSessions = sessions;
    for (const item of sessions) {
      this.localSessions.delete(item.sessionId);
    }
    this.hasLoaded = true;
    this.postSessions();
  }

  getSessionUpdatedAt(sessionId: string): string | undefined {
    return (
      this.serverSessions.find((item) => item.sessionId === sessionId)
        ?.updatedAt ?? this.localSessions.get(sessionId)?.updatedAt
    );
  }

  getCustomTitle(sessionId: string): string | undefined {
    return this.store.getTitle(sessionId);
  }

  syncFromStorage(): void {
    if (this.hasLoaded) {
      this.postSessions();
    }
  }

  private async handleMessage(msg: SidebarToHostMessage): Promise<void> {
    switch (msg.type) {
      case "ready":
        this.post({
          type: "status",
          status: this.lastStatus,
          message: this.lastStatusMessage,
        });
        if (this.auth) {
          this.post({ type: "authState", auth: this.auth.getState() });
        }
        if (this.hasLoaded) {
          this.postSessions();
        }
        if (
          this.lastQuotaFetchAt > 0 ||
          this.quotaLoading ||
          this.lastQuotaError !== undefined
        ) {
          this.post({
            type: "quota",
            groups: this.quotaGroups,
            loading: this.quotaLoading,
            ...(this.lastQuotaError ? { error: this.lastQuotaError } : {}),
          });
        }
        if (!this.hasLoaded) {
          if (!this.sessionsLoading) {
            await this.refresh(false);
          }
        } else {
          void this.refreshQuota(false);
        }
        return;
      case "newSession":
        await this.actions.openNewSession();
        return;
      case "openSession": {
        const found = this.findSummary(msg.sessionId);
        const title = this.store.getTitle(msg.sessionId) ?? found?.title;
        await this.actions.openSession(msg.sessionId, title, found?.cwd);
        return;
      }
      case "archiveSession":
        await this.store.archive(msg.sessionId);
        this.postSessions();
        return;
      case "unarchiveSession":
        await this.store.unarchive(msg.sessionId);
        this.postSessions();
        return;
      case "pinSession":
        await this.store.pin(msg.sessionId);
        this.postSessions();
        return;
      case "unpinSession":
        await this.store.unpin(msg.sessionId);
        this.postSessions();
        return;
      case "renameSession":
        await this.store.rename(msg.sessionId, msg.title);
        this.actions.onSessionRenamed?.(msg.sessionId, msg.title.trim());
        this.postSessions();
        return;
      case "deleteSession":
        await this.store.delete(msg.sessionId);
        this.localSessions.delete(msg.sessionId);
        this.runningIds.delete(msg.sessionId);
        this.tabStatuses.delete(msg.sessionId);
        this.actions.onSessionDeleted?.(msg.sessionId);
        this.postSessions();
        return;
      case "restartServer":
        await this.actions.restartServer();
        return;
      case "refreshQuota":
        await this.refreshQuota(true);
        return;
      case "startLogin":
        this.auth?.startLogin(msg.mode ?? "browser");
        return;
      case "openLogin":
        if (this.actions.openLogin) {
          await this.actions.openLogin();
        } else {
          this.auth?.openLoginPrompt();
        }
        return;
      case "cancelLogin":
        this.auth?.cancelLogin();
        return;
    }
  }

  private findSummary(sessionId: string): SessionSummary | undefined {
    return (
      this.localSessions.get(sessionId) ??
      this.serverSessions.find((item) => item.sessionId === sessionId)
    );
  }

  private postSessions(): void {
    const workspaceCwd = getWorkspaceCwd();
    const homeDir = homedir();
    const merged = new Map<string, SessionSummary>();

    for (const item of this.serverSessions) {
      merged.set(item.sessionId, item);
    }
    for (const [id, item] of this.localSessions) {
      if (!merged.has(id)) {
        merged.set(id, item);
      }
    }

    const sessions: SidebarSession[] = [];
    for (const summary of merged.values()) {
      if (
        this.store.isDeleted(summary.sessionId) ||
        this.draftIds.has(summary.sessionId)
      ) {
        continue;
      }
      if (!matchesSessionCwd(summary.cwd, workspaceCwd, homeDir)) {
        continue;
      }
      const running = this.runningIds.has(summary.sessionId);
      const archived = this.store.isArchived(summary.sessionId);
      sessions.push({
        sessionId: summary.sessionId,
        title: this.store.getTitle(summary.sessionId) ?? summary.title,
        updatedAt: summary.updatedAt,
        active: summary.sessionId === this.activeSessionId,
        running,
        tabStatus:
          this.tabStatuses.get(summary.sessionId) ??
          (running ? "running" : undefined),
        archived,
        pinned: !archived && this.store.isPinned(summary.sessionId),
      });
    }

    sessions.sort((a, b) => {
      const pinnedDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pinnedDiff !== 0) {
        return pinnedDiff;
      }
      const timeA = Date.parse(a.updatedAt) || 0;
      const timeB = Date.parse(b.updatedAt) || 0;
      return timeB - timeA;
    });

    this.post({
      type: "sessions",
      sessions,
      loading: this.sessionsLoading,
    });
  }

  private post(message: HostToSidebarMessage): void {
    void this.view?.webview.postMessage(message);
  }
}
