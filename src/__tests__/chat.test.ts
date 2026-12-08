import { describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

vi.mock("vscode", () => ({}));

import {
  RecoveryStore,
  formatSlashNotice,
  formatTokens,
  parseSlashCommand,
} from "../chat";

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

  it("formats /compact without delta", () => {
    expect(
      formatSlashNotice("/compact", {
        usageBefore: 12_000,
        usageAfter: 12_000,
      }),
    ).toEqual({
      text: "Context compacted (12K)",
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
