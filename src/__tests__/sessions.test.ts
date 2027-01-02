import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import type { AcpClient } from "../acp";
import type {
  HostToSidebarMessage,
  QuotaGroup,
  SidebarToHostMessage,
} from "../types";

const quotaMocks = vi.hoisted(() => ({
  fetchQuota: vi.fn<
    (
      output?: vscode.OutputChannel,
      signal?: AbortSignal,
    ) => Promise<QuotaGroup[]>
  >(),
}));

vi.mock("vscode", () => ({
  Uri: {
    joinPath: (...parts: Array<{ fsPath?: string } | string>) => ({
      toString: () =>
        parts
          .map((part) => (typeof part === "string" ? part : (part.fsPath ?? "")))
          .join("/"),
    }),
  },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: "/repo" } }],
  },
}));

vi.mock("../quota", () => ({
  fetchQuota: quotaMocks.fetchQuota,
}));

import { matchesSessionCwd, SessionStore, SidebarProvider } from "../sessions";

function createMemento(initial: Record<string, unknown> = {}): {
  memento: vscode.Memento;
  data: Map<string, unknown>;
  updates: string[];
} {
  const data = new Map<string, unknown>(Object.entries(initial));
  const updates: string[] = [];
  const memento: vscode.Memento = {
    keys: () => Array.from(data.keys()),
    get<T>(key: string, defaultValue?: T): T {
      return (data.has(key) ? data.get(key) : defaultValue) as T;
    },
    update(key: string, value: unknown): Thenable<void> {
      updates.push(key);
      if (value === undefined) {
        data.delete(key);
      } else {
        data.set(key, structuredClone(value));
      }
      return Promise.resolve();
    },
  };
  return { memento, data, updates };
}

const HOME = "/Users/alice";

describe("matchesSessionCwd", () => {
  it("matches only home dir and empty cwd when no workspace is open", () => {
    expect(matchesSessionCwd("", undefined, HOME)).toBe(true);
    expect(matchesSessionCwd(HOME, undefined, HOME)).toBe(true);
    expect(matchesSessionCwd(`${HOME}/`, undefined, HOME)).toBe(true);
    expect(matchesSessionCwd(`${HOME}/acme/app`, undefined, HOME)).toBe(false);
    expect(matchesSessionCwd(`${HOME}/projects/x`, undefined, HOME)).toBe(false);
    expect(matchesSessionCwd("/tmp/other", undefined, HOME)).toBe(false);
  });

  it("matches only exact home dir and empty cwd when workspace equals homeDir", () => {
    expect(matchesSessionCwd("", HOME, HOME)).toBe(true);
    expect(matchesSessionCwd(HOME, HOME, HOME)).toBe(true);
    expect(matchesSessionCwd(`${HOME}/`, `${HOME}/`, HOME)).toBe(true);
    expect(matchesSessionCwd(`${HOME}/acme/app`, HOME, HOME)).toBe(false);
    expect(matchesSessionCwd(`${HOME}/projects/x`, HOME, HOME)).toBe(false);
  });

  it("matches only exact project workspace and excludes child or parent dirs", () => {
    const workspace = `${HOME}/acme`;
    expect(matchesSessionCwd(workspace, workspace, HOME)).toBe(true);
    expect(matchesSessionCwd(`${workspace}/`, workspace, HOME)).toBe(true);
    expect(matchesSessionCwd(workspace, `${workspace}/`, HOME)).toBe(true);
    expect(matchesSessionCwd(`${workspace}/app`, workspace, HOME)).toBe(false);
    expect(matchesSessionCwd(`${workspace}/a/b`, `${workspace}/`, HOME)).toBe(
      false,
    );
    expect(matchesSessionCwd(`${HOME}/acme-2`, workspace, HOME)).toBe(false);
    expect(matchesSessionCwd(HOME, workspace, HOME)).toBe(false);
    expect(matchesSessionCwd("", workspace, HOME)).toBe(false);
  });

  it("matches Windows paths case-insensitively and excludes child dirs", () => {
    const winHome = "C:\\Users\\alice";
    const workspace = "c:\\Users\\alice\\projects";
    expect(
      matchesSessionCwd("C:\\Users\\alice\\projects", workspace, winHome, "win32"),
    ).toBe(true);
    expect(
      matchesSessionCwd("C:/Users/alice/projects/", workspace, winHome, "win32"),
    ).toBe(true);
    expect(
      matchesSessionCwd(
        "C:\\Users\\alice\\projects\\sub-repo",
        workspace,
        winHome,
        "win32",
      ),
    ).toBe(false);
  });

  it("matches ACP POSIX-style and URL-encoded Windows drive paths", () => {
    const winHome = "C:\\Users\\alice";
    for (const workspace of ["E:\\Frontend\\moex", "e:\\Frontend\\moex"]) {
      expect(
        matchesSessionCwd("/e:/Frontend/moex", workspace, winHome, "win32"),
      ).toBe(true);
      expect(
        matchesSessionCwd("/e%3A/Frontend/moex", workspace, winHome, "win32"),
      ).toBe(true);
      expect(
        matchesSessionCwd("/E%3a/Frontend/moex/", workspace, winHome, "win32"),
      ).toBe(true);
      expect(
        matchesSessionCwd("/e:/Frontend/moex/sub", workspace, winHome, "win32"),
      ).toBe(false);
    }
    expect(matchesSessionCwd("/e:", "E:\\", winHome, "win32")).toBe(true);
    expect(matchesSessionCwd("/e%3A/", "E:\\", winHome, "win32")).toBe(true);
  });
});

describe("SessionStore", () => {
  it("persists trimmed titles and ignores blank renames", async () => {
    const { memento } = createMemento();
    const store = new SessionStore(memento);

    await store.rename("chat-1", "  Release prep  ");
    await store.rename("chat-1", "   ");

    expect(store.getTitle("chat-1")).toBe("Release prep");

    const reloaded = new SessionStore(memento);
    expect(reloaded.getTitle("chat-1")).toBe("Release prep");
  });

  it("does not clobber custom titles across windows on draft delete or archive", async () => {
    const { memento, updates } = createMemento();
    const windowA = new SessionStore(memento);
    const windowB = new SessionStore(memento);

    await windowA.rename("chat-1", "Architecture notes");
    updates.length = 0;

    await windowB.delete("draft-1");
    await windowB.archive("chat-2");

    expect(updates).toEqual([
      "agyCode.sessionMeta.v1",
      "agyCode.sessionMeta.v1",
    ]);
    expect(windowA.getTitle("chat-1")).toBe("Architecture notes");
    expect(windowB.getTitle("chat-1")).toBe("Architecture notes");
    expect(windowA.isDeleted("draft-1")).toBe(true);
    expect(windowA.isArchived("chat-2")).toBe(true);
  });

  it("migrates legacy titles from sessionMeta and prioritizes sessionTitles", async () => {
    const { memento } = createMemento({
      "agyCode.sessionMeta.v1": {
        archived: ["chat-old"],
        deleted: [],
        titles: {
          "chat-1": "Legacy One",
          "chat-2": "Legacy Two",
        },
      },
    });
    const store = new SessionStore(memento);

    expect(store.getTitle("chat-1")).toBe("Legacy One");
    expect(store.getTitle("chat-2")).toBe("Legacy Two");

    await store.archive("chat-3");
    expect(store.getTitle("chat-1")).toBe("Legacy One");
    expect(store.getTitle("chat-2")).toBe("Legacy Two");

    await store.rename("chat-1", "Updated One");
    expect(store.getTitle("chat-1")).toBe("Updated One");

    await store.delete("chat-2");
    expect(store.getTitle("chat-2")).toBeUndefined();
    expect(store.isDeleted("chat-2")).toBe(true);

    await store.delete("chat-1");
    expect(store.getTitle("chat-1")).toBeUndefined();
  });

  it("persists pinned sessions and supports pin, unpin, and isPinned", async () => {
    const { memento, updates } = createMemento();
    const store = new SessionStore(memento);

    expect(store.isPinned("chat-1")).toBe(false);

    await store.pin("chat-1");
    await store.pin("chat-1");
    expect(store.isPinned("chat-1")).toBe(true);
    expect(updates).toEqual(["agyCode.sessionPinned.v1"]);

    const reloaded = new SessionStore(memento);
    expect(reloaded.isPinned("chat-1")).toBe(true);

    await reloaded.unpin("chat-1");
    await reloaded.unpin("chat-1");
    expect(reloaded.isPinned("chat-1")).toBe(false);
    expect(updates).toEqual([
      "agyCode.sessionPinned.v1",
      "agyCode.sessionPinned.v1",
    ]);
  });

  it("isolates pinned state from archive and rename writes across windows", async () => {
    const { memento, updates } = createMemento();
    const windowA = new SessionStore(memento);
    const windowB = new SessionStore(memento);

    await windowA.pin("chat-1");
    await windowA.rename("chat-1", "Pinned notes");
    updates.length = 0;

    await windowB.archive("chat-2");
    await windowB.rename("chat-3", "Other title");

    expect(updates).toEqual([
      "agyCode.sessionMeta.v1",
      "agyCode.sessionTitles.v1",
    ]);
    expect(windowA.isPinned("chat-1")).toBe(true);
    expect(windowB.isPinned("chat-1")).toBe(true);
    expect(windowB.getTitle("chat-1")).toBe("Pinned notes");
    expect(windowA.isArchived("chat-2")).toBe(true);
  });

  it("auto-unpins a session when archived and clears pin when deleted", async () => {
    const { memento, updates } = createMemento();
    const store = new SessionStore(memento);

    await store.pin("chat-1");
    await store.pin("chat-2");
    await store.rename("chat-2", "Custom");
    updates.length = 0;

    await store.archive("chat-1");
    expect(store.isArchived("chat-1")).toBe(true);
    expect(store.isPinned("chat-1")).toBe(false);
    expect(store.isPinned("chat-2")).toBe(true);
    expect(updates).toEqual([
      "agyCode.sessionMeta.v1",
      "agyCode.sessionPinned.v1",
    ]);

    updates.length = 0;
    await store.delete("chat-2");
    expect(store.isDeleted("chat-2")).toBe(true);
    expect(store.isPinned("chat-2")).toBe(false);
    expect(store.getTitle("chat-2")).toBeUndefined();
    expect(updates).toEqual([
      "agyCode.sessionMeta.v1",
      "agyCode.sessionTitles.v1",
      "agyCode.sessionPinned.v1",
    ]);
  });

  it("ignores pin requests for archived and deleted sessions", async () => {
    const { memento, updates } = createMemento();
    const store = new SessionStore(memento);

    await store.archive("archived-1");
    await store.delete("deleted-1");
    updates.length = 0;

    await store.pin("archived-1");
    await store.pin("deleted-1");

    expect(store.isPinned("archived-1")).toBe(false);
    expect(store.isPinned("deleted-1")).toBe(false);
    expect(updates).toEqual([]);
    expect(memento.get("agyCode.sessionPinned.v1")).toBeUndefined();
  });
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createSidebarHarness(options?: {
  listSessions?: ReturnType<typeof vi.fn>;
}) {
  const { memento } = createMemento();
  const store = new SessionStore(memento);
  const posted: HostToSidebarMessage[] = [];
  const listSessions =
    options?.listSessions ?? vi.fn(async () => []);
  let messageHandler: ((msg: SidebarToHostMessage) => void) | undefined;

  const sidebar = new SidebarProvider(
    { fsPath: "/ext" } as vscode.Uri,
    { listSessions } as unknown as AcpClient,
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
      postMessage: async (msg: HostToSidebarMessage) => {
        posted.push(msg);
        return true;
      },
      onDidReceiveMessage: (handler: (msg: SidebarToHostMessage) => void) => {
        messageHandler = handler;
        return { dispose: () => undefined };
      },
    },
    onDidDispose: () => ({ dispose: () => undefined }),
  } as unknown as vscode.WebviewView);

  const sendMessage = async (msg: SidebarToHostMessage) => {
    messageHandler?.(msg);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  return { sidebar, store, posted, listSessions, sendMessage };
}

describe("SidebarProvider", () => {
  beforeEach(() => {
    quotaMocks.fetchQuota.mockReset();
  });

  it("handles pinSession and unpinSession messages and sorts pinned sessions first", async () => {
    const { sidebar, posted, sendMessage } = createSidebarHarness();

    sidebar.applyServerSessions([
      {
        sessionId: "old",
        cwd: "/repo",
        title: "Old",
        updatedAt: "2026-05-01T08:00:00Z",
      },
      {
        sessionId: "mid",
        cwd: "/repo",
        title: "Mid",
        updatedAt: "2026-05-01T10:00:00Z",
      },
      {
        sessionId: "new",
        cwd: "/repo",
        title: "New",
        updatedAt: "2026-05-01T12:00:00Z",
      },
    ]);

    posted.length = 0;
    await sendMessage({ type: "pinSession", sessionId: "old" });
    let msg = posted.at(-1);
    expect(msg?.type).toBe("sessions");
    if (msg?.type === "sessions") {
      expect(msg.sessions.map((s) => [s.sessionId, s.pinned])).toEqual([
        ["old", true],
        ["new", false],
        ["mid", false],
      ]);
    }

    await sendMessage({ type: "pinSession", sessionId: "mid" });
    msg = posted.at(-1);
    expect(msg?.type).toBe("sessions");
    if (msg?.type === "sessions") {
      expect(msg.sessions.map((s) => [s.sessionId, s.pinned])).toEqual([
        ["mid", true],
        ["old", true],
        ["new", false],
      ]);
    }

    await sendMessage({ type: "unpinSession", sessionId: "mid" });
    msg = posted.at(-1);
    expect(msg?.type).toBe("sessions");
    if (msg?.type === "sessions") {
      expect(msg.sessions.map((s) => [s.sessionId, s.pinned])).toEqual([
        ["old", true],
        ["new", false],
        ["mid", false],
      ]);
    }

    await sendMessage({ type: "archiveSession", sessionId: "old" });
    msg = posted.at(-1);
    expect(msg?.type).toBe("sessions");
    if (msg?.type === "sessions") {
      expect(msg.sessions.map((s) => [s.sessionId, s.pinned, s.archived])).toEqual([
        ["new", false, false],
        ["mid", false, false],
        ["old", false, true],
      ]);
    }
  });

  it("supersedes an in-flight quota fetch on forced refresh and aborts the previous signal", async () => {
    const first = createDeferred<QuotaGroup[]>();
    const second = createDeferred<QuotaGroup[]>();
    const signals: Array<AbortSignal | undefined> = [];

    quotaMocks.fetchQuota
      .mockImplementationOnce((_output, signal) => {
        signals.push(signal);
        return first.promise;
      })
      .mockImplementationOnce((_output, signal) => {
        signals.push(signal);
        return second.promise;
      });

    const { sidebar, posted } = createSidebarHarness();

    const p1 = sidebar.refreshQuota(true);
    expect(signals[0]?.aborted).toBe(false);

    const p2 = sidebar.refreshQuota(true);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // Late rejection/resolution from the superseded request must be ignored
    first.reject(new Error("aborted stale request"));
    await p1;

    const staleErrors = posted.filter(
      (m) => m.type === "quota" && m.error !== undefined,
    );
    expect(staleErrors).toEqual([]);

    const freshGroups: QuotaGroup[] = [
      {
        name: "Claude",
        buckets: [{ id: "claude-5h", window: "5h", remainingPercent: 80 }],
      },
    ];
    second.resolve(freshGroups);
    await p2;

    expect(posted.at(-1)).toEqual({
      type: "quota",
      groups: freshGroups,
      loading: false,
    });
  });

  it("replays quota error on ready, retries after failure, and recovers on manual refresh", async () => {
    const freshGroups: QuotaGroup[] = [
      {
        name: "Gemini",
        buckets: [{ id: "gemini-5h", window: "5h", remainingPercent: 95 }],
      },
    ];
    quotaMocks.fetchQuota
      .mockRejectedValueOnce(new Error("Network down"))
      .mockRejectedValueOnce(new Error("Still down"))
      .mockResolvedValueOnce(freshGroups);

    const { sidebar, posted, sendMessage } = createSidebarHarness();

    // Cold ready triggers refresh(false) -> single refreshQuota(false), no duplicate fetch
    await sendMessage({ type: "ready" });
    expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(1);
    expect(
      posted.filter((m) => m.type === "quota"),
    ).toEqual([
      { type: "quota", groups: [], loading: true },
      { type: "quota", groups: [], loading: false, error: "Network down" },
    ]);

    // Subsequent ready replays the cached error and triggers background retry
    posted.length = 0;
    await sendMessage({ type: "ready" });
    expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(2);
    expect(
      posted.filter((m) => m.type === "quota"),
    ).toEqual([
      { type: "quota", groups: [], loading: false, error: "Network down" },
      { type: "quota", groups: [], loading: true },
      { type: "quota", groups: [], loading: false, error: "Still down" },
    ]);

    // Manual refreshQuota recovers cleanly
    posted.length = 0;
    await sendMessage({ type: "refreshQuota" });
    expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(3);
    expect(
      posted.filter((m) => m.type === "quota"),
    ).toEqual([
      { type: "quota", groups: [], loading: true },
      { type: "quota", groups: freshGroups, loading: false },
    ]);

    // Dispose aborts an in-flight quota fetch
    const hanging = createDeferred<QuotaGroup[]>();
    let capturedSignal: AbortSignal | undefined;
    quotaMocks.fetchQuota.mockImplementationOnce((_output, signal) => {
      capturedSignal = signal;
      return hanging.promise;
    });
    const pending = sidebar.refreshQuota(true);
    expect(capturedSignal?.aborted).toBe(false);
    sidebar.dispose();
    expect(capturedSignal?.aborted).toBe(true);
    hanging.reject(new Error("aborted on dispose"));
    await pending;
  });

  it("skips refreshQuota(false) within QUOTA_TTL_MS when cached quotaGroups are non-empty and error-free", async () => {
    let now = 100_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const freshGroups: QuotaGroup[] = [
        {
          name: "Claude",
          buckets: [{ id: "claude-5h", window: "5h", remainingPercent: 80 }],
        },
      ];
      quotaMocks.fetchQuota.mockResolvedValue(freshGroups);

      const { sidebar, posted } = createSidebarHarness();

      await sidebar.refreshQuota(false);
      expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(1);

      posted.length = 0;
      now = 129_999;
      await sidebar.refreshQuota(false);
      expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(1);
      expect(posted).toEqual([]);

      now = 130_000;
      await sidebar.refreshQuota(false);
      expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("does not skip refreshQuota(false) within QUOTA_TTL_MS when lastQuotaError is set over cached groups", async () => {
    let now = 100_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const cachedGroups: QuotaGroup[] = [
        {
          name: "Claude",
          buckets: [{ id: "claude-5h", window: "5h", remainingPercent: 70 }],
        },
      ];
      const recoveredGroups: QuotaGroup[] = [
        {
          name: "Claude",
          buckets: [{ id: "claude-5h", window: "5h", remainingPercent: 75 }],
        },
      ];
      quotaMocks.fetchQuota
        .mockResolvedValueOnce(cachedGroups)
        .mockRejectedValueOnce(new Error("Transient error"))
        .mockResolvedValueOnce(recoveredGroups);

      const { sidebar, posted } = createSidebarHarness();

      await sidebar.refreshQuota(false);
      expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(1);

      now = 101_000;
      await sidebar.refreshQuota(true);
      expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(2);
      expect(posted.at(-1)).toEqual({
        type: "quota",
        groups: cachedGroups,
        loading: false,
        error: "Transient error",
      });

      now = 102_000;
      await sidebar.refreshQuota(false);
      expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(3);
      expect(posted.at(-1)).toEqual({
        type: "quota",
        groups: recoveredGroups,
        loading: false,
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("does not abort an in-flight quota fetch or duplicate refresh when ready arrives during initial loading", async () => {
    const sessionsDeferred = createDeferred<[]>();
    const quotaDeferred = createDeferred<QuotaGroup[]>();
    const listSessions = vi.fn(() => sessionsDeferred.promise);
    const signals: Array<AbortSignal | undefined> = [];

    quotaMocks.fetchQuota.mockImplementation((_output, signal) => {
      signals.push(signal);
      return quotaDeferred.promise;
    });

    const { sidebar, posted, sendMessage } = createSidebarHarness({
      listSessions,
    });

    const initialRefresh = sidebar.refresh();
    expect(listSessions).toHaveBeenCalledTimes(1);
    expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    posted.length = 0;
    await sendMessage({ type: "ready" });

    expect(listSessions).toHaveBeenCalledTimes(1);
    expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);
    expect(posted).toContainEqual({
      type: "quota",
      groups: [],
      loading: true,
    });

    sessionsDeferred.resolve([]);
    quotaDeferred.resolve([]);
    await initialRefresh;
  });

  it("reuses valid cached quota on ready after an earlier listSessions failure", async () => {
    let now = 100_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const freshGroups: QuotaGroup[] = [
        {
          name: "Claude",
          buckets: [{ id: "claude-5h", window: "5h", remainingPercent: 90 }],
        },
      ];
      const listSessions = vi
        .fn()
        .mockRejectedValueOnce(new Error("Server starting"))
        .mockResolvedValueOnce([]);
      quotaMocks.fetchQuota.mockResolvedValue(freshGroups);

      const { sendMessage } = createSidebarHarness({ listSessions });

      await sendMessage({ type: "ready" });
      expect(listSessions).toHaveBeenCalledTimes(1);
      expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(1);

      now = 105_000;
      await sendMessage({ type: "ready" });
      expect(listSessions).toHaveBeenCalledTimes(2);
      expect(quotaMocks.fetchQuota).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
