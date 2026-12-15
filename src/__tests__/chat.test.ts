import { describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

vi.mock("vscode", () => ({}));

import {
  OpenTabStore,
  RecoveryStore,
  appendTextPart,
  appendThoughtPart,
  appendToolPart,
  findChatWebviewTabs,
  formatOpenFileError,
  formatSlashNotice,
  formatTokens,
  getRevealLabel,
  parseDroppedUri,
  parseSlashCommand,
  resolveLocalImagePath,
  type OpenTabRecord,
} from "../chat";
import type { ChatMessage } from "../types";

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
