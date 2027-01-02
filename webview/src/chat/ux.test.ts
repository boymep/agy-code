import { describe, expect, it } from "vitest";
import {
  areMessagesEquivalent,
  reconcileChatState,
  reconcileMessages,
  type ChatMessage,
  type ChatState,
} from "../../../src/types";
import {
  extractDroppedUris,
  hasDraggedFiles,
  nextDragDepthOnEnter,
  nextDragDepthOnOver,
  shouldActivateDropOverlay,
  shouldClearDropOnLeave,
  shouldClearDropOnPointerMove,
} from "./drop";
import { handleListEnter, handleListTab } from "./lists";
import { filterSlashCommands, type RankableCommand } from "./slash";

function makeData(map: Record<string, string>) {
  return {
    getData(format: string): string {
      return map[format] ?? "";
    },
  };
}

describe("filterSlashCommands", () => {
  const commands: RankableCommand[] = [
    { name: "help", description: "Shortcuts and available slash commands" },
    { name: "settings", description: "Extension settings", aliases: ["config"] },
    { name: "goal", description: "Complete current goal" },
    { name: "compact", description: "Compact conversation" },
    { name: "commit", description: "Create a git commit" },
    { name: "compare", description: "Compare branches" },
    { name: "recompact", description: "Re-run compaction" },
    { name: "com", description: "Exact com command" },
    { name: "tools", description: "Tools panel", aliases: ["com"] },
    { name: "alt", description: "Alias prefix", aliases: ["combo"] },
  ];

  it("returns commands unchanged for empty or whitespace query", () => {
    expect(filterSlashCommands(commands, "")).toBe(commands);
    expect(filterSlashCommands(commands, "   ")).toBe(commands);
  });

  it("ranks exact name, exact alias, name prefix, alias prefix, substring, then description", () => {
    const names = filterSlashCommands(commands, "com").map((c) => c.name);
    expect(names).toEqual([
      "com",
      "tools",
      "compact",
      "commit",
      "compare",
      "alt",
      "recompact",
      "help",
      "goal",
    ]);
  });

  it("ranks /compact ahead of /help and /goal for /com and preserves tier order", () => {
    const subset: RankableCommand[] = [
      { name: "help", description: "Shortcuts and available slash commands" },
      { name: "goal", description: "Complete current goal" },
      { name: "compact", description: "Compact conversation" },
      { name: "commit", description: "Create a git commit" },
      { name: "compare", description: "Compare branches" },
    ];
    expect(filterSlashCommands(subset, "com").map((c) => c.name)).toEqual([
      "compact",
      "commit",
      "compare",
      "help",
      "goal",
    ]);
  });

  it("matches case-insensitively and returns empty array when nothing matches", () => {
    expect(filterSlashCommands(commands, "CON").map((c) => c.name)).toEqual([
      "settings",
      "compact",
    ]);
    expect(filterSlashCommands(commands, "zzz")).toEqual([]);
  });
});

describe("hasDraggedFiles", () => {
  it("detects standard file and VS Code explorer drag types", () => {
    expect(hasDraggedFiles({ types: ["Files"] })).toBe(true);
    expect(hasDraggedFiles({ types: ["text/uri-list"] })).toBe(true);
    expect(hasDraggedFiles({ types: ["application/vnd.code.uri-list"] })).toBe(
      true,
    );
    expect(hasDraggedFiles({ types: ["codefiles"] })).toBe(true);
    expect(
      hasDraggedFiles({ types: ["application/vnd.code.tree.explorer"] }),
    ).toBe(true);
    expect(hasDraggedFiles({ types: [], files: [{}] })).toBe(true);
  });

  it("returns false for plain text drags and nullish transfers", () => {
    expect(hasDraggedFiles({ types: ["text/plain", "text/html"], files: [] })).toBe(
      false,
    );
    expect(hasDraggedFiles(null)).toBe(false);
    expect(hasDraggedFiles(undefined)).toBe(false);
  });
});

describe("drop overlay guards", () => {
  it("suppresses activation for local drags inside the webview", () => {
    expect(shouldActivateDropOverlay({ types: ["text/uri-list"] }, true)).toBe(
      false,
    );
    expect(shouldActivateDropOverlay({ types: ["Files"] }, true)).toBe(false);
    expect(shouldActivateDropOverlay({ types: ["text/uri-list"] }, false)).toBe(
      true,
    );
    expect(shouldActivateDropOverlay({ types: ["text/plain"] }, false)).toBe(
      false,
    );
    expect(shouldActivateDropOverlay(null, false)).toBe(false);
  });

  it("tracks dragDepth consistently across enter and over events", () => {
    expect(nextDragDepthOnEnter(0)).toBe(1);
    expect(nextDragDepthOnEnter(1)).toBe(2);
    expect(nextDragDepthOnEnter(-1)).toBe(1);
    expect(nextDragDepthOnOver(0)).toBe(1);
    expect(nextDragDepthOnOver(2)).toBe(2);
  });

  it("clears on dragleave when cursor leaves document or depth reaches zero", () => {
    const insideTarget = {} as EventTarget;
    expect(shouldClearDropOnLeave(3, null)).toBe(true);
    expect(shouldClearDropOnLeave(3, undefined)).toBe(true);
    expect(shouldClearDropOnLeave(1, insideTarget)).toBe(true);
    expect(shouldClearDropOnLeave(0, insideTarget)).toBe(true);
    expect(shouldClearDropOnLeave(2, insideTarget)).toBe(false);
  });

  it("clears stuck overlay on pointer/mouse move when no buttons are held", () => {
    expect(shouldClearDropOnPointerMove(true, 0)).toBe(true);
    expect(shouldClearDropOnPointerMove(true, 1)).toBe(false);
    expect(shouldClearDropOnPointerMove(false, 0)).toBe(false);
  });
});

describe("extractDroppedUris", () => {
  it("parses text/uri-list with CRLF and comments", () => {
    const dt = makeData({
      "text/uri-list":
        "# comment line\r\nfile:///Users/alice/a.ts\r\n\r\nfile:///Users/alice/b.ts\n# another\nfile:///Users/alice/a.ts",
    });
    expect(extractDroppedUris(dt)).toEqual([
      "file:///Users/alice/a.ts",
      "file:///Users/alice/b.ts",
    ]);
  });

  it("merges codefiles JSON array and deduplicates preserving order", () => {
    const dt = makeData({
      "text/uri-list": "file:///Users/alice/a.ts",
      codefiles: JSON.stringify([
        "file:///Users/alice/a.ts",
        "/Users/alice/b.ts",
        "  ",
      ]),
    });
    expect(extractDroppedUris(dt)).toEqual([
      "file:///Users/alice/a.ts",
      "/Users/alice/b.ts",
    ]);
  });

  it("handles invalid codefiles JSON gracefully and falls back to file:// in text/plain", () => {
    expect(
      extractDroppedUris(
        makeData({
          codefiles: "{not-json",
          "text/plain": "not a uri\r\nfile:///tmp/one.md\nfile:///tmp/two.md",
        }),
      ),
    ).toEqual(["file:///tmp/one.md", "file:///tmp/two.md"]);
  });

  it("ignores non-file text/plain and handles nullish transfer", () => {
    expect(extractDroppedUris(makeData({ "text/plain": "hello world" }))).toEqual(
      [],
    );
    expect(extractDroppedUris(null)).toEqual([]);
  });

  it("parses application/vnd.code.uri-list and deduplicates with text/uri-list", () => {
    const dt = makeData({
      "text/uri-list": "file:///Users/alice/a.ts",
      "application/vnd.code.uri-list":
        "# vscode\r\nfile:///Users/alice/a.ts\r\nfile:///Users/alice/c.ts",
    });
    expect(extractDroppedUris(dt)).toEqual([
      "file:///Users/alice/a.ts",
      "file:///Users/alice/c.ts",
    ]);
  });
});

describe("handleListEnter", () => {
  it("continues dash, asterisk, and unicode bullet lists", () => {
    expect(handleListEnter("- Alpha", 7, 7)).toEqual({
      value: "- Alpha\n- ",
      caret: 10,
    });
    expect(handleListEnter("* Beta", 6, 6)).toEqual({
      value: "* Beta\n* ",
      caret: 9,
    });
    expect(handleListEnter("• Alpha", 7, 7)).toEqual({
      value: "• Alpha\n• ",
      caret: 10,
    });
  });

  it("increments dot and parenthesis numbered list items sequentially", () => {
    const step1 = handleListEnter("1. First", 8, 8);
    expect(step1).toEqual({ value: "1. First\n2. ", caret: 12 });

    const withSecond = `${step1!.value}Second`;
    const step2 = handleListEnter(
      withSecond,
      withSecond.length,
      withSecond.length,
    );
    expect(step2).toEqual({ value: "1. First\n2. Second\n3. ", caret: 22 });

    expect(handleListEnter("1) Alpha", 8, 8)).toEqual({
      value: "1) Alpha\n2) ",
      caret: 12,
    });
  });

  it("does not delete standalone or first empty list items", () => {
    expect(handleListEnter("1. ", 3, 3)).toEqual({
      value: "1. \n2. ",
      caret: 7,
    });
    expect(handleListEnter("- ", 2, 2)).toEqual({
      value: "- \n- ",
      caret: 5,
    });
    expect(handleListEnter("Plan:\n1. ", 9, 9)).toEqual({
      value: "Plan:\n1. \n2. ",
      caret: 13,
    });
    expect(handleListEnter("1. First\n\n1. ", 13, 13)).toEqual({
      value: "1. First\n\n1. \n2. ",
      caret: 17,
    });
  });

  it("preserves indentation for nested bullet and numbered sublists", () => {
    expect(handleListEnter("- Parent\n  - Child", 18, 18)).toEqual({
      value: "- Parent\n  - Child\n  - ",
      caret: 23,
    });
    expect(handleListEnter("1. Top\n  9. Sub", 15, 15)).toEqual({
      value: "1. Top\n  9. Sub\n  10. ",
      caret: 22,
    });
  });

  it("splits text mid-line and when caret is right before text", () => {
    expect(handleListEnter("1. Hello world", 9, 9)).toEqual({
      value: "1. Hello \n2. world",
      caret: 13,
    });
    expect(handleListEnter("1. First", 3, 3)).toEqual({
      value: "1. \n2. First",
      caret: 7,
    });
    expect(handleListEnter("- foo bar", 5, 6)).toEqual({
      value: "- foo\n- bar",
      caret: 8,
    });
  });

  it("exits list cleanly on unindented empty item after a list line", () => {
    expect(handleListEnter("- First\n- ", 10, 10)).toEqual({
      value: "- First\n",
      caret: 8,
    });
    expect(handleListEnter("1. First\n2. ", 12, 12)).toEqual({
      value: "1. First\n",
      caret: 9,
    });
  });

  it("outdents empty nested list items step by step before exiting", () => {
    const outdented = handleListEnter("- Parent\n  - Child\n  - ", 23, 23);
    expect(outdented).toEqual({
      value: "- Parent\n  - Child\n- ",
      caret: 21,
    });

    expect(
      handleListEnter(outdented!.value, outdented!.caret, outdented!.caret),
    ).toEqual({
      value: "- Parent\n  - Child\n",
      caret: 19,
    });

    const numOutdent = handleListEnter("1. Parent\n  1. Child\n  2. ", 26, 26);
    expect(numOutdent).toEqual({
      value: "1. Parent\n  1. Child\n2. ",
      caret: 24,
    });

    expect(handleListEnter("1. Parent\n\t1. Child\n\t2. ", 24, 24)).toEqual({
      value: "1. Parent\n\t1. Child\n2. ",
      caret: 23,
    });

    expect(handleListEnter("- Parent\n  1. Child\n  2. ", 25, 25)).toEqual({
      value: "- Parent\n  1. Child\n1. ",
      caret: 23,
    });
  });

  it("renumbers subsequent same-indent numbered items and skips deeper nested lines", () => {
    expect(handleListEnter("1. First\n2. Second\n3. Third", 8, 8)).toEqual({
      value: "1. First\n2. \n3. Second\n4. Third",
      caret: 12,
    });

    expect(
      handleListEnter("1. First\n  - Sub\n2. Second\n3. Third", 8, 8),
    ).toEqual({
      value: "1. First\n2. \n  - Sub\n3. Second\n4. Third",
      caret: 12,
    });

    expect(
      handleListEnter("1. Top\n  1. Sub A\n  2. Sub B\n2. Next", 17, 17),
    ).toEqual({
      value: "1. Top\n  1. Sub A\n  2. \n  3. Sub B\n2. Next",
      caret: 23,
    });

    expect(handleListEnter("1. A\n2. B\n\n1. X\n2. Y", 4, 4)).toEqual({
      value: "1. A\n2. \n3. B\n\n1. X\n2. Y",
      caret: 8,
    });

    expect(handleListEnter("1) Alpha\n2) Beta", 8, 8)).toEqual({
      value: "1) Alpha\n2) \n3) Beta",
      caret: 12,
    });
  });

  it("handles Windows CRLF pasted lists cleanly", () => {
    expect(handleListEnter("1. One\r\n2. Two", 14, 14)).toEqual({
      value: "1. One\r\n2. Two\n3. ",
      caret: 18,
    });
    expect(handleListEnter("1. One\r\n2. ", 11, 11)).toEqual({
      value: "1. One\r\n",
      caret: 8,
    });
    expect(handleListEnter("1. One\r\n2. Two", 6, 6)).toEqual({
      value: "1. One\n2. \r\n3. Two",
      caret: 10,
    });
  });

  it("replaces multi-line selections across list items cleanly", () => {
    expect(handleListEnter("1. First\n2. Second\n3. Third", 5, 15)).toEqual({
      value: "1. Fi\n2. ond\n3. Third",
      caret: 9,
    });
    expect(
      handleListEnter("1. First\n2. Second\n3. Third\n4. Fourth", 8, 27),
    ).toEqual({
      value: "1. First\n2. \n3. Fourth",
      caret: 12,
    });
    expect(handleListEnter("1. First\n2. Second\n3. Third", 3, 18)).toEqual({
      value: "1. \n2. \n3. Third",
      caret: 7,
    });
  });

  it("returns null for non-list lines and edge cases", () => {
    expect(handleListEnter("Plain text", 10, 10)).toBeNull();
    expect(handleListEnter("---", 3, 3)).toBeNull();
    expect(handleListEnter("--flag", 6, 6)).toBeNull();
    expect(handleListEnter("-1", 2, 2)).toBeNull();
    expect(handleListEnter("1.5", 3, 3)).toBeNull();
    expect(handleListEnter("2026. Year", 10, 10)).toBeNull();
    expect(handleListEnter("1.", 2, 2)).toBeNull();
    expect(handleListEnter("1.NoSpace", 9, 9)).toBeNull();
    expect(handleListEnter("-NoSpace", 8, 8)).toBeNull();
    expect(handleListEnter("1. First", 0, 0)).toBeNull();
    expect(handleListEnter("", 0, 0)).toBeNull();
  });
});

describe("handleListTab", () => {
  it("indents bullet and numbered list lines by two spaces", () => {
    expect(handleListTab("- Alpha\n- ", 10, 10)).toEqual({
      value: "- Alpha\n  - ",
      caret: 12,
    });
    expect(handleListTab("• Bullet", 4, 4)).toEqual({
      value: "  • Bullet",
      caret: 6,
    });
    expect(handleListTab("1. First", 8, 8)).toEqual({
      value: "  1. First",
      caret: 10,
    });
    expect(handleListTab("1) Paren", 8, 8)).toEqual({
      value: "  1) Paren",
      caret: 10,
    });
    expect(handleListTab("* Star", 4, 4)).toEqual({
      value: "  * Star",
      caret: 6,
    });
  });

  it("returns null for plain text or non-collapsed selection", () => {
    expect(handleListTab("Plain text", 5, 5)).toBeNull();
    expect(handleListTab("2026. Year", 10, 10)).toBeNull();
    expect(handleListTab("- Item", 2, 5)).toBeNull();
    expect(handleListTab("1. Item", 0, 3)).toBeNull();
  });
});

describe("chat state reconciliation", () => {
  function makeMsg(overrides: Partial<ChatMessage> & { id: string }): ChatMessage {
    return {
      role: "assistant",
      text: "Hello",
      timestamp: 1000,
      ...overrides,
    };
  }

  function makeState(
    sessionId: string,
    messages: ChatMessage[],
    overrides: Partial<ChatState> = {},
  ): ChatState {
    return {
      sessionId,
      title: "Test",
      cwd: "/repo",
      messages,
      queued: [],
      running: false,
      configOptions: [],
      modes: [],
      currentModeId: "auto",
      commands: [],
      ...overrides,
    };
  }

  it("preserves exact object references for unchanged messages and replaces modified ones", () => {
    const m1 = makeMsg({
      id: "m-1",
      role: "user",
      text: "Question",
      attachments: [
        { id: "a-1", name: "spec.md", mimeType: "text/markdown", kind: "file" },
      ],
    });
    const m2 = makeMsg({
      id: "m-2",
      text: "Initial answer",
      thoughts: "Thinking",
      parts: [
        { type: "thought", text: "Thinking" },
        { type: "tool", toolCallId: "t-1" },
        { type: "text", text: "Initial answer" },
      ],
      tools: [
        {
          id: "t-1",
          title: "Read file",
          status: "in_progress",
          output: "partial",
        },
      ],
      streaming: true,
    });
    const m3 = makeMsg({
      id: "m-3",
      role: "notice",
      tone: "success",
      text: "Interrupted",
      action: { id: "continue", label: "Continue" },
    });

    const current = [m1, m2, m3];

    // Identical clone keeps the exact array & item references
    const sameClone = structuredClone(current);
    const sameResult = reconcileMessages(current, sameClone);
    expect(sameResult).toBe(current);
    expect(sameResult[0]).toBe(m1);
    expect(sameResult[1]).toBe(m2);
    expect(sameResult[2]).toBe(m3);

    // Update m2 tool output & streaming, clear m3 action, append m4; m1 stays identical
    const incoming: ChatMessage[] = [
      structuredClone(m1),
      {
        ...structuredClone(m2),
        streaming: false,
        tools: [
          {
            id: "t-1",
            title: "Read file",
            status: "completed",
            output: "partial + done",
          },
        ],
      },
      { ...structuredClone(m3), action: undefined },
      makeMsg({ id: "m-4", role: "user", text: "Next" }),
    ];

    const next = reconcileMessages(current, incoming);
    expect(next).not.toBe(current);
    expect(next).toHaveLength(4);
    expect(next[0]).toBe(m1);
    expect(next[1]).toBe(incoming[1]);
    expect(next[1]).not.toBe(m2);
    expect(next[2]).toBe(incoming[2]);
    expect(next[2]).not.toBe(m3);
    expect(next[3]).toBe(incoming[3]);
  });

  it("detects changes across parts, images, and attachments", () => {
    const base = makeMsg({
      id: "m-1",
      text: "Same text",
      parts: [{ type: "text", text: "Same text" }],
      images: [{ id: "img-1", mimeType: "image/png", data: "AAAA" }],
    });
    expect(areMessagesEquivalent(base, structuredClone(base))).toBe(true);
    expect(
      areMessagesEquivalent(base, {
        ...structuredClone(base),
        parts: [{ type: "text", text: "Changed part" }],
      }),
    ).toBe(false);
    expect(
      areMessagesEquivalent(base, {
        ...structuredClone(base),
        images: [
          { id: "img-1", mimeType: "image/png", data: "AAAA" },
          { id: "img-2", mimeType: "image/png", data: "BBBB" },
        ],
      }),
    ).toBe(false);
  });

  it("reconcileChatState updates fields in place and replaces messages on session switch", () => {
    const m1 = makeMsg({ id: "m-1", text: "Keep me" });
    const m2 = makeMsg({ id: "m-2", text: "Streaming...", streaming: true });
    const target = makeState("sess-1", [m1, m2], {
      running: true,
      hasOlderMessages: true,
      totalMessages: 50,
    });

    reconcileChatState(
      target,
      makeState(
        "sess-1",
        [
          structuredClone(m1),
          { ...structuredClone(m2), text: "Done!", streaming: false },
        ],
        {
          running: false,
          hasOlderMessages: true,
          totalMessages: 50,
        },
      ),
    );

    expect(target.running).toBe(false);
    expect(target.hasOlderMessages).toBe(true);
    expect(target.totalMessages).toBe(50);
    expect(target.messages[0]).toBe(m1);
    expect(target.messages[1].text).toBe("Done!");
    expect(target.messages[1]).not.toBe(m2);

    // Switching sessions never reuses references even if message IDs collide
    const otherM1 = makeMsg({ id: "m-1", text: "Keep me" });
    reconcileChatState(target, makeState("sess-2", [otherM1]));
    expect(target.sessionId).toBe("sess-2");
    expect(target.messages).toHaveLength(1);
    expect(target.messages[0]).toBe(otherM1);
    expect(target.messages[0]).not.toBe(m1);
  });

  it("reconcileChatState detects changes in thought timing and turnUsage", () => {
    const m1 = makeMsg({
      id: "m-thought",
      text: "Answer",
      parts: [
        { type: "thought", text: "Reasoning", startedAt: 1000 },
        { type: "text", text: "Answer" },
      ],
      turnUsage: {
        inputTokens: 100,
        outputTokens: 50,
        thoughtTokens: 20,
        cachedReadTokens: 10,
        cachedWriteTokens: 5,
        totalTokens: 170,
      },
    });
    const target = makeState("sess-usage", [m1]);

    // Identical thought timing & turnUsage keeps the exact reference
    reconcileChatState(target, makeState("sess-usage", [structuredClone(m1)]));
    expect(target.messages[0]).toBe(m1);

    // Updating thought durationMs replaces the message
    const withDuration: ChatMessage = {
      ...structuredClone(m1),
      parts: [
        { type: "thought", text: "Reasoning", startedAt: 1000, durationMs: 2500 },
        { type: "text", text: "Answer" },
      ],
    };
    reconcileChatState(target, makeState("sess-usage", [withDuration]));
    expect(target.messages[0]).toBe(withDuration);
    expect(target.messages[0]).not.toBe(m1);

    // Updating thought startedAt replaces the message
    const withStartedAt: ChatMessage = {
      ...structuredClone(withDuration),
      parts: [
        { type: "thought", text: "Reasoning", startedAt: 1100, durationMs: 2500 },
        { type: "text", text: "Answer" },
      ],
    };
    reconcileChatState(target, makeState("sess-usage", [withStartedAt]));
    expect(target.messages[0]).toBe(withStartedAt);
    expect(target.messages[0]).not.toBe(withDuration);

    // Updating any turnUsage field replaces the message
    const withUpdatedUsage: ChatMessage = {
      ...structuredClone(withStartedAt),
      turnUsage: {
        ...withStartedAt.turnUsage,
        outputTokens: 75,
      },
    };
    reconcileChatState(target, makeState("sess-usage", [withUpdatedUsage]));
    expect(target.messages[0]).toBe(withUpdatedUsage);
    expect(target.messages[0]).not.toBe(withStartedAt);

    // Clearing turnUsage replaces the message
    const withoutUsage: ChatMessage = {
      ...structuredClone(withUpdatedUsage),
      turnUsage: undefined,
    };
    reconcileChatState(target, makeState("sess-usage", [withoutUsage]));
    expect(target.messages[0]).toBe(withoutUsage);
    expect(target.messages[0]).not.toBe(withUpdatedUsage);
  });
});
