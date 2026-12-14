import { describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

vi.mock("vscode", () => ({}));

import { matchesSessionCwd, SessionStore } from "../sessions";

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
});
