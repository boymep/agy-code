import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import * as vscode from "vscode";
import type { AcpClient } from "./acp";
import { fetchQuota } from "./quota";
import type {
  HostToSidebarMessage,
  QuotaGroup,
  ServerStatus,
  SessionSummary,
  SidebarSession,
  SidebarToHostMessage,
} from "./types";

const STORAGE_KEY = "agyCode.sessionMeta.v1";
const QUOTA_TTL_MS = 30_000;

interface PersistedMeta {
  archived: string[];
  deleted: string[];
  titles: Record<string, string>;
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
    `img-src ${webview.cspSource} data: blob:`,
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

function normalizePath(targetPath: string): string {
  const resolved = resolve(targetPath);
  return resolved.length > 1 && resolved.endsWith(sep)
    ? resolved.slice(0, -1)
    : resolved;
}

export function matchesSessionCwd(
  sessionCwd: string,
  workspaceCwd: string | undefined,
  homeDir: string,
): boolean {
  const normalizedHome = normalizePath(homeDir);
  if (!workspaceCwd || normalizePath(workspaceCwd) === normalizedHome) {
    return !sessionCwd || normalizePath(sessionCwd) === normalizedHome;
  }
  if (!sessionCwd) {
    return false;
  }
  const left = normalizePath(sessionCwd);
  const right = normalizePath(workspaceCwd);
  const prefix = right.endsWith(sep) ? right : `${right}${sep}`;
  return left === right || left.startsWith(prefix);
}

export function getWorkspaceCwd(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

export class SessionStore {
  private readonly storage: vscode.Memento;
  private meta: PersistedMeta;

  constructor(storage: vscode.Memento) {
    this.storage = storage;
    const saved = storage.get<Partial<PersistedMeta>>(STORAGE_KEY);
    this.meta = {
      archived: Array.isArray(saved?.archived) ? [...saved.archived] : [],
      deleted: Array.isArray(saved?.deleted) ? [...saved.deleted] : [],
      titles: saved?.titles ? { ...saved.titles } : {},
    };
  }

  archive(sessionId: string): void {
    if (!this.meta.archived.includes(sessionId)) {
      this.meta.archived.push(sessionId);
      this.save();
    }
  }

  unarchive(sessionId: string): void {
    const next = this.meta.archived.filter((id) => id !== sessionId);
    if (next.length !== this.meta.archived.length) {
      this.meta.archived = next;
      this.save();
    }
  }

  isArchived(sessionId: string): boolean {
    return this.meta.archived.includes(sessionId);
  }

  delete(sessionId: string): void {
    if (!this.meta.deleted.includes(sessionId)) {
      this.meta.deleted.push(sessionId);
    }
    delete this.meta.titles[sessionId];
    this.meta.archived = this.meta.archived.filter((id) => id !== sessionId);
    this.save();
  }

  isDeleted(sessionId: string): boolean {
    return this.meta.deleted.includes(sessionId);
  }

  rename(sessionId: string, title: string): void {
    const trimmed = title.trim();
    if (!trimmed) {
      return;
    }
    this.meta.titles[sessionId] = trimmed;
    this.save();
  }

  getTitle(sessionId: string): string | undefined {
    return this.meta.titles[sessionId];
  }

  private save(): void {
    void this.storage.update(STORAGE_KEY, this.meta);
  }
}

export interface SidebarActions {
  openNewSession: () => void | Promise<void>;
  openSession: (sessionId: string, title?: string, cwd?: string) => void | Promise<void>;
  restartServer: () => void | Promise<void>;
  onSessionRenamed?: (sessionId: string, title: string) => void;
  onSessionDeleted?: (sessionId: string) => void;
}

export class SidebarProvider implements vscode.WebviewViewProvider {
  private readonly extensionUri: vscode.Uri;
  private readonly acp: AcpClient;
  private readonly store: SessionStore;
  private readonly actions: SidebarActions;
  private readonly output?: vscode.OutputChannel;
  private view?: vscode.WebviewView;
  private serverSessions: SessionSummary[] = [];
  private readonly localSessions = new Map<string, SessionSummary>();
  private readonly runningIds = new Set<string>();
  private readonly draftIds = new Set<string>();
  private activeSessionId?: string;
  private hasLoaded = false;
  private sessionsLoading = false;
  private lastStatus: ServerStatus = "idle";
  private lastStatusMessage?: string;
  private quotaGroups: QuotaGroup[] = [];
  private quotaLoading = false;
  private lastQuotaFetchAt = 0;

  constructor(
    extensionUri: vscode.Uri,
    acp: AcpClient,
    store: SessionStore,
    actions: SidebarActions,
    output?: vscode.OutputChannel,
  ) {
    this.extensionUri = extensionUri;
    this.acp = acp;
    this.store = store;
    this.actions = actions;
    this.output = output;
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

  async refresh(): Promise<void> {
    void this.refreshQuota(true);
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
      this.post({ type: "error", message });
    } finally {
      this.sessionsLoading = false;
      this.postSessions();
    }
  }

  async refreshQuota(force = false): Promise<void> {
    if (this.quotaLoading) {
      return;
    }
    if (!force && Date.now() - this.lastQuotaFetchAt < QUOTA_TTL_MS) {
      return;
    }
    this.quotaLoading = true;
    this.post({
      type: "quota",
      groups: this.quotaGroups,
      loading: true,
    });
    try {
      this.quotaGroups = await fetchQuota(this.output);
      this.lastQuotaFetchAt = Date.now();
      this.quotaLoading = false;
      this.post({
        type: "quota",
        groups: this.quotaGroups,
        loading: false,
      });
    } catch (err) {
      this.quotaLoading = false;
      const error = err instanceof Error ? err.message : String(err);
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
    this.store.delete(sessionId);
    this.localSessions.delete(sessionId);
    this.serverSessions = this.serverSessions.filter(
      (item) => item.sessionId !== sessionId,
    );
    this.runningIds.delete(sessionId);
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

  postStatus(status: ServerStatus, message?: string): void {
    this.lastStatus = status;
    this.lastStatusMessage = message;
    this.post({ type: "status", status, message });
  }

  getCustomTitle(sessionId: string): string | undefined {
    return this.store.getTitle(sessionId);
  }

  private async handleMessage(msg: SidebarToHostMessage): Promise<void> {
    switch (msg.type) {
      case "ready":
        this.post({
          type: "status",
          status: this.lastStatus,
          message: this.lastStatusMessage,
        });
        if (this.hasLoaded) {
          this.postSessions();
        }
        if (this.lastQuotaFetchAt > 0 || this.quotaLoading) {
          this.post({
            type: "quota",
            groups: this.quotaGroups,
            loading: this.quotaLoading,
          });
        }
        void this.refreshQuota(false);
        if (!this.hasLoaded) {
          await this.refresh();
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
        this.store.archive(msg.sessionId);
        this.postSessions();
        return;
      case "unarchiveSession":
        this.store.unarchive(msg.sessionId);
        this.postSessions();
        return;
      case "renameSession":
        this.store.rename(msg.sessionId, msg.title);
        this.actions.onSessionRenamed?.(msg.sessionId, msg.title.trim());
        this.postSessions();
        return;
      case "deleteSession":
        this.store.delete(msg.sessionId);
        this.localSessions.delete(msg.sessionId);
        this.actions.onSessionDeleted?.(msg.sessionId);
        this.postSessions();
        return;
      case "restartServer":
        await this.actions.restartServer();
        return;
      case "refreshQuota":
        await this.refreshQuota(true);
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
      sessions.push({
        sessionId: summary.sessionId,
        title: this.store.getTitle(summary.sessionId) ?? summary.title,
        updatedAt: summary.updatedAt,
        active: summary.sessionId === this.activeSessionId,
        running: this.runningIds.has(summary.sessionId),
        archived: this.store.isArchived(summary.sessionId),
      });
    }

    sessions.sort((a, b) => {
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
