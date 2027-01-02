import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type {
  ChatState,
  ChatToHostMessage,
  PersistedWebviewState,
} from "../src/types";
import {
  attachErrorGuards,
  clearPosted,
  getPosted,
  mountWebview,
  sendHostMessage,
} from "./harness";

const ONE_PIXEL_PNG = [
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
  156, 99, 248, 207, 192, 240, 31, 0, 5, 0, 1, 255, 137, 153, 61, 29, 0, 0, 0,
  0, 73, 69, 78, 68, 174, 66, 96, 130,
];

function makeChatState(overrides: Partial<ChatState> = {}): ChatState {
  return {
    sessionId: "session-1",
    title: "Implement E2E suite",
    cwd: "/Users/alice/project",
    messages: [],
    queued: [],
    running: false,
    configOptions: [
      {
        id: "model",
        name: "Model",
        category: "model",
        currentValue: "gemini-2.5-pro",
        options: [
          { value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
          { value: "claude-sonnet-4", name: "Claude Sonnet 4" },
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
      { id: "default", name: "Ask", description: "Ask before actions" },
      { id: "accept-edits", name: "Accept edits", description: "Auto edits" },
      { id: "auto", name: "Auto", description: "Full auto" },
      { id: "plan", name: "Plan", description: "Plan only" },
    ],
    currentModeId: "auto",
    commands: [
      { name: "review", description: "Review staged changes" },
      { name: "plan", description: "Create implementation plan", inputHint: "<goal>" },
      { name: "compact", description: "Compact conversation" },
    ],
    ...overrides,
  };
}

async function pastePng(page: Page, name: string): Promise<void> {
  await page.evaluate(
    ({ bytes, fileName }) => {
      const textarea = document.querySelector("textarea");
      if (!textarea) {
        throw new Error("textarea missing");
      }
      const dt = new DataTransfer();
      const file = new File([new Uint8Array(bytes)], fileName, {
        type: "image/png",
      });
      dt.items.add(file);
      const event = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      textarea.dispatchEvent(event);
    },
    { bytes: ONE_PIXEL_PNG, fileName: name }
  );
}

async function dropTextFile(
  page: Page,
  name: string,
  content: string
): Promise<void> {
  await page.evaluate(
    ({ fileName, text }) => {
      const target = document.querySelector(".composer-wrap");
      if (!target) {
        throw new Error("composer-wrap missing");
      }
      const dt = new DataTransfer();
      dt.items.add(new File([text], fileName, { type: "text/plain" }));
      target.dispatchEvent(
        new DragEvent("dragenter", {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        })
      );
      target.dispatchEvent(
        new DragEvent("dragover", {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        })
      );
      target.dispatchEvent(
        new DragEvent("drop", {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        })
      );
    },
    { fileName: name, text: content }
  );
}

test.describe("Chat webview", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
  });

  test("renders empty state and handles Shift+Enter newline and Enter send", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });
    await clearPosted(page);

    await expect(page.locator(".empty-state .brand-mark")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Agy Code" })
    ).toBeVisible();
    await expect(page.locator(".brand-hint kbd")).toHaveText(["Shift", "Tab"]);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.click();
    await input.type("First line");
    await input.press("Shift+Enter");
    await input.type("Second line");
    await expect(input).toHaveValue("First line\nSecond line");
    expect(await getPosted(page)).toEqual([]);

    await input.press("Enter");
    await expect(input).toHaveValue("");
    const posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: "send",
        text: "First line\nSecond line",
        attachments: [],
        clientId: expect.any(String),
      })
    );
    await expect(page.locator(".user-text")).toHaveText(
      "First line\nSecond line"
    );

    errors.assertClean();
  });

  test("supports mid-turn follow-up sending and stopping while running", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        running: true,
        messages: [
          { id: "u-1", role: "user", text: "Start work", timestamp: Date.now() },
        ],
      }),
    });
    await clearPosted(page);

    const stopBtn = page.getByRole("button", { name: "Stop generation" });
    const followUpBtn = page.getByRole("button", { name: "Send follow-up" });
    await expect(stopBtn).toBeVisible();
    await expect(followUpBtn).toHaveCount(0);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.fill("Also update tests");
    await expect(stopBtn).toBeVisible();
    await expect(followUpBtn).toBeVisible();

    await input.press("Enter");
    let posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: "send",
        text: "Also update tests",
        attachments: [],
        clientId: expect.any(String),
      })
    );
    await expect(stopBtn).toBeVisible();

    await clearPosted(page);
    await stopBtn.click();
    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual({ type: "cancel" });

    errors.assertClean();
  });

  test("renders and removes queued prompts for pending sessions", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({ sessionId: "pending-1" }),
    });
    await clearPosted(page);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.fill("Queued question");
    await input.press("Enter");

    const queuedList = page.getByLabel("Queued messages");
    await expect(queuedList).toBeVisible();
    await expect(queuedList).toContainText("Queued");
    await expect(queuedList).toContainText("Queued question");

    await clearPosted(page);
    await page.getByRole("button", { name: "Remove queued message" }).click();
    await expect(queuedList).toHaveCount(0);
    const posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: "removeQueued" });

    errors.assertClean();
  });

  test("handles pasted images, dropped files, and attach menu without DataCloneError", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });
    await clearPosted(page);

    await pastePng(page, "shot.png");
    const preview = page.locator(".att-pill-img img.att-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("src", /^data:image\/png;base64,/);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.fill("Check screenshot");
    await input.press("Enter");

    await expect(page.locator(".error-banner")).toHaveCount(0);
    let posted = await getPosted<ChatToHostMessage>(page);
    const imgSend = posted.find((m) => m.type === "send");
    expect(imgSend).toBeDefined();
    if (imgSend && imgSend.type === "send") {
      expect(imgSend.attachments).toHaveLength(1);
      expect(imgSend.attachments[0]).toMatchObject({
        name: "shot.png",
        kind: "image",
        mimeType: "image/png",
      });
      expect(imgSend.attachments[0].content?.length).toBeGreaterThan(10);
    }

    await sendHostMessage(page, { type: "turnDone" });
    await clearPosted(page);
    await dropTextFile(page, "notes.txt", "hello from drag and drop");
    await expect(page.locator(".att-pill", { hasText: "notes.txt" })).toBeVisible();
    await page.getByRole("button", { name: "Remove notes.txt" }).click();
    await expect(page.locator(".att-pill")).toHaveCount(0);

    await dropTextFile(page, "notes.txt", "second drop content");
    await expect(page.locator(".att-pill", { hasText: "notes.txt" })).toBeVisible();
    await page.getByRole("button", { name: /Send/ }).click();

    await expect(page.locator(".error-banner")).toHaveCount(0);
    posted = await getPosted<ChatToHostMessage>(page);
    const fileSend = posted.find((m) => m.type === "send");
    expect(fileSend).toBeDefined();
    if (fileSend && fileSend.type === "send") {
      expect(fileSend.attachments).toHaveLength(1);
      expect(fileSend.attachments[0]).toMatchObject({
        name: "notes.txt",
        kind: "file",
        content: "second drop content",
      });
    }

    await clearPosted(page);
    await page.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("button", { name: "Attach files..." }).click();
    await page.getByRole("button", { name: "Attach" }).click();
    await page.getByRole("button", { name: "Attach image..." }).click();
    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([{ type: "pickFiles" }, { type: "pickImages" }]);

    errors.assertClean();
  });

  test("renders editor selection chip, sends selection, and dismisses it", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });
    await clearPosted(page);

    const selection = {
      filePath: "/Users/alice/project/BA.txt",
      fileName: "BA.txt",
      startLine: 10,
      endLine: 12,
      lineCount: 3,
      text: "line 10\nline 11\nline 12",
      languageId: "plaintext",
    };
    await sendHostMessage(page, { type: "selectionChanged", selection });

    const chip = page.locator(".composer-wrap .sel-chip");
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("BA.txt · 3 lines");

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.fill("Explain this");
    await input.press("Enter");

    let posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: "send",
        text: "Explain this",
        attachments: [],
        selection,
        clientId: expect.any(String),
      })
    );

    await clearPosted(page);
    await page.getByRole("button", { name: "Dismiss selection" }).click();
    await expect(chip).toHaveCount(0);
    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([{ type: "dismissSelection" }]);

    errors.assertClean();
  });

  test("navigates slash commands, model config, and mode switching", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });
    await clearPosted(page);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await page.getByRole("button", { name: "Slash commands" }).click();
    const listbox = page.getByRole("listbox", { name: "Slash commands" });
    await expect(listbox).toBeVisible();
    await expect(listbox.getByRole("option")).toHaveCount(14);

    await input.fill("/comp");
    await expect(listbox.getByRole("option")).toHaveCount(1);
    await expect(listbox).toContainText("/compact");

    await input.fill("/pl");
    await expect(listbox.getByRole("option")).toHaveCount(2);
    await input.press("ArrowDown");
    await expect(listbox.getByRole("option").nth(1)).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await input.press("Enter");
    await expect(input).toHaveValue("/plan ");
    await expect(listbox).toBeHidden();

    await input.fill("/");
    await expect(listbox).toBeVisible();
    await input.press("Escape");
    await expect(listbox).toBeHidden();
    await expect(input).toHaveValue("");

    await page.locator(".model-pill").click();
    await page.getByRole("button", { name: "Claude Sonnet 4" }).click();
    await page.locator(".model-pill").click();
    await page.getByRole("button", { name: "High" }).click();
    let posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([
      { type: "setConfig", configId: "model", value: "claude-sonnet-4" },
      { type: "setConfig", configId: "thought_level", value: "high" },
    ]);
    await expect(page.locator(".model-name")).toHaveText("Claude Sonnet 4");
    await expect(page.locator(".thought-name")).toHaveText("High");

    await clearPosted(page);
    await page.locator(".mode-pill").click();
    await page.locator(".popover").getByRole("button", { name: /Plan/ }).click();
    await expect(page.locator(".mode-pill")).toHaveClass(/is-plan/);

    await input.focus();
    await input.press("Shift+Tab");
    await input.press("Shift+Tab");
    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([
      { type: "setMode", modeId: "plan" },
      { type: "setMode", modeId: "default" },
      { type: "setMode", modeId: "accept-edits" },
    ]);

    errors.assertClean();
  });

  test("streams thoughts, tools, markdown with XSS protection, permissions, and masked badge", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        messages: [
          {
            id: "u-1",
            role: "user",
            text: "Check [EMAIL_1] with [SECRET_1]",
            masked: ["EMAIL", "SECRET"],
            timestamp: Date.now(),
          },
        ],
      }),
    });
    await clearPosted(page);

    await expect(page.locator(".masked-pill")).toContainText(
      "Masked: EMAIL, SECRET"
    );

    await sendHostMessage(page, {
      type: "thoughtDelta",
      messageId: "a-1",
      delta: "Checking global config first.",
    });
    await expect(page.locator(".stream-label")).toHaveText("Thinking…");

    const thoughtToggle = page.locator(".thought-toggle");
    await expect(thoughtToggle).toHaveAttribute("aria-expanded", "false");
    await thoughtToggle.click();
    await expect(thoughtToggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".thought-body")).toHaveText(
      "Checking global config first."
    );
    await thoughtToggle.click();
    await expect(page.locator(".thought-body")).toHaveCount(0);

    const diff = {
      path: "/Users/alice/.gemini/config/GEMINI.md",
      oldText: "old line",
      newText: "new line",
    };
    await sendHostMessage(page, {
      type: "toolUpdate",
      messageId: "a-1",
      tool: {
        id: "t-1",
        title: "File /Users/alice/.gemini/config/GEMINI.md",
        status: "in_progress",
        input: '{"path":"/Users/alice/.gemini/config/GEMINI.md"}',
        output: "Read 42 lines",
        locations: [{ path: "/Users/alice/.gemini/config/GEMINI.md", line: 12 }],
        diff,
      },
    });
    await expect(page.locator(".stream-label")).toHaveText("Working…");
    await expect(page.locator(".tool-title")).toHaveText(
      "File ~/.gemini/config/GEMINI.md"
    );

    await page.locator(".loc-btn").click();
    await page.getByRole("button", { name: "View diff" }).click();
    let posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([
      {
        type: "openFile",
        path: "/Users/alice/.gemini/config/GEMINI.md",
        line: 12,
      },
      { type: "openDiff", diff },
    ]);

    await page.locator(".tool-main").click();
    await expect(page.locator(".tool-body")).toContainText("Input");
    await expect(page.locator(".tool-body")).toContainText("Read 42 lines");

    await sendHostMessage(page, {
      type: "toolUpdate",
      messageId: "a-1",
      tool: {
        id: "t-1",
        title: "File /Users/alice/.gemini/config/GEMINI.md",
        status: "completed",
        input: '{"path":"/Users/alice/.gemini/config/GEMINI.md"}',
        output: "Read 42 lines",
        locations: [{ path: "/Users/alice/.gemini/config/GEMINI.md", line: 12 }],
        diff,
      },
    });

    await sendHostMessage(page, {
      type: "streamDelta",
      messageId: "a-1",
      delta:
        'Done:\n\n```ts\nconst answer = 42;\n```\n\n<script>window.__xss=1</script><img src=x onerror="window.__xss=2">',
    });
    await expect(page.locator(".stream-label")).toHaveText("Writing…");

    await sendHostMessage(page, { type: "turnDone", messageId: "a-1" });
    await expect(page.locator(".stream-indicator")).toHaveCount(0);

    await expect(page.locator(".md pre code")).toHaveText("const answer = 42;");
    await expect(page.locator(".md script")).toHaveCount(0);
    const xss = await page.evaluate(
      () => (window as unknown as { __xss?: unknown }).__xss
    );
    expect(xss).toBeUndefined();

    await clearPosted(page);
    const copyBtn = page.locator("[data-copy-code]");
    await copyBtn.click();
    await expect(copyBtn).toHaveText("Copied");
    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([{ type: "copyText", text: "const answer = 42;" }]);

    await clearPosted(page);
    const options = [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ];
    await sendHostMessage(page, {
      type: "permissionRequest",
      prompt: {
        requestId: "req-1",
        sessionId: "session-1",
        title: "Run tests",
        detail: "npm test",
        options,
      },
    });
    await expect(page.locator(".perm-card")).toBeVisible();
    await page.getByRole("button", { name: "Allow" }).click();
    await expect(page.locator(".perm-card")).toHaveCount(0);

    await sendHostMessage(page, {
      type: "permissionRequest",
      prompt: {
        requestId: "req-2",
        sessionId: "session-1",
        title: "Delete temp file",
        options,
      },
    });
    await page.getByRole("button", { name: "Deny" }).click();

    await sendHostMessage(page, {
      type: "permissionRequest",
      prompt: {
        requestId: "req-3",
        sessionId: "session-1",
        title: "Write config",
        options,
      },
    });
    await expect(page.locator(".perm-card")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".perm-card")).toHaveCount(0);

    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([
      { type: "resolvePermission", requestId: "req-1", optionId: "allow" },
      { type: "resolvePermission", requestId: "req-2", optionId: "deny" },
      { type: "resolvePermission", requestId: "req-3", cancelled: true },
    ]);

    errors.assertClean();
  });

  test("renders interactive elicitation poll card for single-select, multi-select, other, decline, and Escape cancel", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({ running: true }),
    });
    await clearPosted(page);

    await sendHostMessage(page, {
      type: "elicitationRequest",
      prompt: {
        requestId: "elicit-1",
        sessionId: "session-1",
        mode: "form",
        message: "The agent has 2 questions.",
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              type: "string",
              title: "Which database?",
              oneOf: [
                { const: "pg", title: "PostgreSQL" },
                { const: "sqlite", title: "SQLite" },
              ],
            },
            q0_other: {
              type: "string",
              title: "Other",
              description: "Optional free-form answer",
            },
            q1: {
              type: "array",
              title: "Which features?",
              items: {
                anyOf: [
                  { const: "auth", title: "Auth" },
                  { const: "billing", title: "Billing" },
                ],
              },
            },
          },
          required: ["q0", "q1"],
        },
      },
    });

    const card = page.locator(".elicit-card");
    await expect(card).toBeVisible();
    await expect(card).toContainText("The agent has 2 questions.");
    await expect(card).toContainText("Which database?");
    await expect(card).toContainText("Which features?");

    const submitBtn = card.getByRole("button", { name: "Submit" });
    await expect(submitBtn).toBeDisabled();

    await card.getByRole("radio", { name: "PostgreSQL" }).click();
    await expect(submitBtn).toBeDisabled();

    await card.getByRole("checkbox", { name: "Auth" }).click();
    await card.getByRole("checkbox", { name: "Billing" }).click();
    await expect(submitBtn).toBeEnabled();

    await card.getByPlaceholder("Other (optional)").fill("With pgvector");
    await submitBtn.click();
    await expect(card).toHaveCount(0);

    await sendHostMessage(page, {
      type: "elicitationRequest",
      prompt: {
        requestId: "elicit-2",
        sessionId: "session-1",
        mode: "form",
        message: "The agent has a question.",
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              type: "string",
              title: "Proceed?",
              oneOf: [{ const: "yes", title: "Yes" }],
            },
          },
        },
      },
    });
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Decline" }).click();
    await expect(card).toHaveCount(0);

    await sendHostMessage(page, {
      type: "elicitationRequest",
      prompt: {
        requestId: "elicit-3",
        sessionId: "session-1",
        mode: "form",
        message: "One more question",
        requestedSchema: {
          type: "object",
          properties: {
            note: { type: "string", title: "Note" },
          },
        },
      },
    });
    await expect(card).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    const posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([
      {
        type: "resolveElicitation",
        requestId: "elicit-1",
        action: "accept",
        content: {
          q0: "pg",
          q0_other: "With pgvector",
          q1: ["auth", "billing"],
        },
      },
      {
        type: "resolveElicitation",
        requestId: "elicit-2",
        action: "decline",
      },
      {
        type: "resolveElicitation",
        requestId: "elicit-3",
        action: "cancel",
      },
    ]);

    errors.assertClean();
  });

  test("renders italic success and error notice messages for slash commands", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    const now = Date.now();
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        messages: [
          { id: "u-1", role: "user", text: "/compact", timestamp: now },
          {
            id: "n-1",
            role: "notice",
            tone: "success",
            text: "Context compacted (48K → 12.3K)",
            timestamp: now + 1,
          },
          { id: "u-2", role: "user", text: "/compact", timestamp: now + 2 },
          {
            id: "n-2",
            role: "notice",
            tone: "error",
            text: "/compact failed: Nothing to compact",
            timestamp: now + 3,
          },
        ],
      }),
    });

    const notices = page.locator(".msg-notice");
    await expect(notices).toHaveCount(2);
    await expect(page.locator(".error-banner")).toHaveCount(0);

    const successNotice = notices.nth(0);
    await expect(successNotice).toHaveAttribute("role", "status");
    await expect(successNotice).not.toHaveClass(/is-error/);
    await expect(successNotice).toHaveText("Context compacted (48K → 12.3K)");

    const errorNotice = notices.nth(1);
    await expect(errorNotice).toHaveAttribute("role", "alert");
    await expect(errorNotice).toHaveClass(/is-error/);
    await expect(errorNotice).toHaveText("/compact failed: Nothing to compact");

    const successStyle = await successNotice
      .locator(".notice-text")
      .evaluate((el) => {
        const cs = getComputedStyle(el);
        return { fontStyle: cs.fontStyle, color: cs.color };
      });
    const errorStyle = await errorNotice
      .locator(".notice-text")
      .evaluate((el) => {
        const cs = getComputedStyle(el);
        return { fontStyle: cs.fontStyle, color: cs.color };
      });

    expect(successStyle.fontStyle).toBe("italic");
    expect(errorStyle.fontStyle).toBe("italic");
    expect(errorStyle.color).not.toBe(successStyle.color);

    errors.assertClean();
  });

  test("handles interrupted reload notice action, draft persistence, and stop notice", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    const now = Date.now();
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        messages: [
          { id: "u-1", role: "user", text: "Refactor chat", timestamp: now },
          {
            id: "n-reload",
            role: "notice",
            tone: "success",
            text: "Generation interrupted by reload",
            action: { id: "continue", label: "Continue" },
            timestamp: now + 1,
          },
        ],
      }),
    });
    await clearPosted(page);

    const notice = page.locator(".msg-notice");
    await expect(notice.locator(".notice-text")).toHaveText(
      "Generation interrupted by reload"
    );
    const noticeFontStyle = await notice
      .locator(".notice-text")
      .evaluate((el) => getComputedStyle(el).fontStyle);
    expect(noticeFontStyle).toBe("italic");

    const continueBtn = notice.getByRole("button", { name: "Continue" });
    await expect(continueBtn).toBeVisible();
    await continueBtn.click();
    await expect(continueBtn).toHaveCount(0);

    let posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([
      { type: "noticeAction", messageId: "n-reload", actionId: "continue" },
    ]);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.fill("Keep this draft across reload");
    const persisted = await page.evaluate(
      () =>
        (window as unknown as { __vscodeState?: PersistedWebviewState })
          .__vscodeState
    );
    expect(persisted).toEqual({
      sessionId: "session-1",
      title: "Implement E2E suite",
      cwd: "/Users/alice/project",
      draft: "Keep this draft across reload",
    });

    const distDir = path.resolve(__dirname, "..", "dist", "webview");
    await page.setContent(
      `<!DOCTYPE html>
<html lang="en" class="vscode-dark" style="color-scheme: dark;">
<head>
  <meta charset="UTF-8" />
  <script>
    window.__posted = [];
    window.__vscodeState = ${JSON.stringify(persisted)};
    window.acquireVsCodeApi = function () {
      return {
        postMessage(msg) {
          window.__posted.push(structuredClone(msg));
        },
        getState() {
          return window.__vscodeState;
        },
        setState(state) {
          window.__vscodeState = structuredClone(state);
        },
      };
    };
  </script>
</head>
<body class="vscode-dark"><div id="app"></div></body>
</html>`,
      { waitUntil: "domcontentloaded" }
    );
    await page.addStyleTag({ path: path.join(distDir, "chat.css") });
    await page.addScriptTag({ path: path.join(distDir, "chat.js") });
    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string }> };
      return Boolean(w.__posted?.some((m) => m.type === "ready"));
    });

    const restoredInput = page.getByPlaceholder("Ask Agy Code...");
    await expect(restoredInput).toHaveValue("Keep this draft across reload");

    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        running: true,
        messages: [
          { id: "u-2", role: "user", text: "Long task", timestamp: now + 2 },
        ],
      }),
    });
    await clearPosted(page);

    await page.getByRole("button", { name: "Stop generation" }).click();
    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([{ type: "cancel" }]);

    await sendHostMessage(page, {
      type: "turnDone",
      stopReason: "cancelled",
    });
    await sendHostMessage(page, {
      type: "state",
      state: makeChatState({
        running: false,
        messages: [
          { id: "u-2", role: "user", text: "Long task", timestamp: now + 2 },
          {
            id: "n-stop",
            role: "notice",
            tone: "success",
            text: "Generation stopped",
            timestamp: now + 3,
          },
        ],
      }),
    });

    await expect(page.getByRole("button", { name: "Stop generation" })).toHaveCount(
      0
    );
    await expect(page.locator(".msg-notice .notice-text")).toHaveText(
      "Generation stopped"
    );

    errors.assertClean();
  });

  test("resolves local markdown images, image links, ACP inline images, and user chips with Lightbox", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    const pngBase64 = Buffer.from(ONE_PIXEL_PNG).toString("base64");
    const pngDataUrl = `data:image/png;base64,${pngBase64}`;
    const now = Date.now();

    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        messages: [
          {
            id: "u-img",
            role: "user",
            text: "Check my screenshot",
            attachments: [
              {
                id: "att-1",
                name: "upload.png",
                path: "/tmp/upload.png",
                mimeType: "image/png",
                kind: "image",
                content: pngBase64,
              },
            ],
            timestamp: now,
          },
          {
            id: "a-img",
            role: "assistant",
            text: "Inline:\n\n![shot](/tmp/shot.png)\n\nSee [dark.png](file:///tmp/dark.png).",
            images: [
              {
                id: "acp-img-1",
                mimeType: "image/png",
                data: pngBase64,
                name: "acp-capture.png",
              },
            ],
            timestamp: now + 1,
          },
        ],
      }),
    });

    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string; src?: string }> };
      const reqs = (w.__posted ?? []).filter((m) => m.type === "resolveImage");
      return reqs.length >= 2;
    });

    const resolveMsgs = (await getPosted<ChatToHostMessage>(page)).filter(
      (m) => m.type === "resolveImage"
    );
    expect(resolveMsgs).toEqual(
      expect.arrayContaining([
        { type: "resolveImage", src: "/tmp/shot.png", epoch: 1 },
        { type: "resolveImage", src: "file:///tmp/dark.png", epoch: 1 },
      ])
    );

    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/shot.png",
      dataUrl: pngDataUrl,
    });
    await sendHostMessage(page, {
      type: "imageResolved",
      src: "file:///tmp/dark.png",
      dataUrl: pngDataUrl,
    });

    const localMdImg = page.locator('.md img[data-local-src="/tmp/shot.png"]');
    await expect(localMdImg).toHaveAttribute("src", pngDataUrl);
    await expect(localMdImg).not.toHaveClass(/is-local/);

    await localMdImg.click();
    const lightbox = page.locator(".lightbox");
    await expect(lightbox).toBeVisible();
    await expect(lightbox.locator("img")).toHaveAttribute("src", pngDataUrl);

    await clearPosted(page);
    await lightbox.getByRole("button", { name: "Open in editor" }).click();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "openFile", path: "/tmp/shot.png" },
    ]);

    await page.keyboard.press("Escape");
    await expect(lightbox).toHaveCount(0);

    await clearPosted(page);
    const fileLink = page.locator('.md a[data-file-href="file:///tmp/dark.png"]');
    await expect(fileLink).toBeVisible();
    await fileLink.click();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "openFile", path: "file:///tmp/dark.png" },
    ]);

    const previewCards = page.locator(".msg-images .msg-image-card");
    await expect(previewCards).toHaveCount(2);

    await previewCards.nth(0).click();
    await expect(lightbox).toBeVisible();
    await expect(lightbox.locator(".lightbox-caption")).toHaveText("acp-capture.png");
    await page.keyboard.press("Escape");
    await expect(lightbox).toHaveCount(0);

    await previewCards.nth(1).click();
    await expect(lightbox).toBeVisible();
    await expect(lightbox.locator(".lightbox-caption")).toHaveText("dark.png");
    await page.keyboard.press("Escape");
    await expect(lightbox).toHaveCount(0);

    const userChip = page.locator(".msg-user button.att-chip.att-image");
    await expect(userChip).toBeVisible();
    await userChip.click();
    await expect(lightbox).toBeVisible();
    await expect(lightbox.locator(".lightbox-caption")).toHaveText("upload.png");
    await lightbox.getByRole("button", { name: "Close preview" }).click();
    await expect(lightbox).toHaveCount(0);

    errors.assertClean();
  });

  test("ranks slash commands so /com highlights /compact ahead of /help and resets selection", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        commands: [
          { name: "goal", description: "Complete current goal" },
          { name: "compact", description: "Compact conversation" },
          { name: "commit", description: "Create a git commit" },
        ],
      }),
    });

    const input = page.getByPlaceholder("Ask Agy Code...");
    const listbox = page.getByRole("listbox", { name: "Slash commands" });

    await input.fill("/c");
    await expect(listbox).toBeVisible();
    await input.press("ArrowDown");
    await expect(listbox.getByRole("option").nth(1)).toHaveAttribute(
      "aria-selected",
      "true"
    );

    await input.fill("/com");
    const options = listbox.getByRole("option");
    await expect(options.nth(0)).toContainText("/compact");
    await expect(options.nth(0)).toHaveAttribute("aria-selected", "true");

    const texts = await options.allTextContents();
    const compactIdx = texts.findIndex((t) => t.includes("/compact"));
    const helpIdx = texts.findIndex((t) => t.includes("/help"));
    const goalIdx = texts.findIndex((t) => t.includes("/goal"));
    expect(compactIdx).toBe(0);
    expect(helpIdx).toBeGreaterThan(compactIdx);
    expect(goalIdx).toBeGreaterThan(compactIdx);

    errors.assertClean();
  });

  test("shows non-interrupting fileError banner and right-click context menu on file links", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        running: true,
        revealLabel: "Reveal in Finder",
        messages: [
          {
            id: "a-files",
            role: "assistant",
            text: "Open [report.pdf](file:///Users/alice/report.pdf) for details.",
            streaming: true,
            timestamp: Date.now(),
          },
        ],
      }),
    });
    await clearPosted(page);

    await sendHostMessage(page, {
      type: "fileError",
      message: 'Cannot open "report.pdf" in VS Code (binary file)',
      path: "/Users/alice/report.pdf",
      canOpenExternal: true,
      canReveal: true,
    });

    const banner = page.locator(".file-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Cannot open "report.pdf"');
    await expect(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
    await expect(page.locator(".stream-indicator")).toBeVisible();

    await banner.getByRole("button", { name: "Open externally" }).click();
    await expect(banner).toHaveCount(0);
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "openFileExternal", path: "/Users/alice/report.pdf" },
    ]);

    await clearPosted(page);
    await sendHostMessage(page, {
      type: "fileError",
      message: 'Cannot open "report.pdf" in VS Code (binary file)',
      path: "/Users/alice/report.pdf",
      canOpenExternal: true,
      canReveal: true,
    });
    await page.locator(".file-banner").getByRole("button", { name: "Reveal in Finder" }).click();
    await expect(page.locator(".file-banner")).toHaveCount(0);
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "revealFile", path: "/Users/alice/report.pdf" },
    ]);

    const fileLink = page.locator('.md a[data-file-href="file:///Users/alice/report.pdf"]');
    const menu = page.getByRole("menu", { name: "File actions" });

    await clearPosted(page);
    await fileLink.click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Open externally" }).click();
    await expect(menu).toHaveCount(0);

    await fileLink.click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Reveal in Finder" }).click();
    await expect(menu).toHaveCount(0);

    await fileLink.click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Copy path" }).click();
    await expect(menu).toHaveCount(0);

    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "openFileExternal", path: "file:///Users/alice/report.pdf" },
      { type: "revealFile", path: "file:///Users/alice/report.pdf" },
      { type: "copyFilePath", path: "file:///Users/alice/report.pdf" },
    ]);

    await fileLink.click({ button: "right" });
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    errors.assertClean();
  });

  test("handles window-wide text/uri-list drag-and-drop with overlay and attachUris", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });
    await clearPosted(page);

    await page.evaluate(() => {
      const target = document.querySelector(".chat-shell");
      if (!target) {
        throw new Error("chat-shell missing");
      }
      const dt = new DataTransfer();
      dt.setData(
        "text/uri-list",
        "# dropped from explorer\r\nfile:///Users/alice/a.ts\r\nfile:///Users/alice/b.ts"
      );
      target.dispatchEvent(
        new DragEvent("dragenter", {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        })
      );
      target.dispatchEvent(
        new DragEvent("dragover", {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        })
      );
    });

    await expect(page.locator(".drop-overlay")).toBeVisible();
    await expect(page.locator(".drop-pill-label")).toHaveText(
      "Drop files to attach"
    );
    await expect(page.locator(".drop-pill-hint")).toHaveText("Esc to dismiss");

    await page.evaluate(() => {
      const target = document.querySelector(".chat-shell");
      if (!target) {
        throw new Error("chat-shell missing");
      }
      const dt = new DataTransfer();
      dt.setData(
        "text/uri-list",
        "# dropped from explorer\r\nfile:///Users/alice/a.ts\r\nfile:///Users/alice/b.ts"
      );
      target.dispatchEvent(
        new DragEvent("drop", {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        })
      );
    });

    await expect(page.locator(".drop-overlay")).toHaveCount(0);
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      {
        type: "attachUris",
        uris: ["file:///Users/alice/a.ts", "file:///Users/alice/b.ts"],
      },
    ]);

    errors.assertClean();
  });

  test("shows loading skeleton when init has loading true and replaces it with messages", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({ loading: true, messages: [] }),
    });

    const skeleton = page.locator(".loading-state");
    await expect(skeleton).toBeVisible();
    await expect(skeleton).toContainText("Loading conversation…");
    await expect(page.locator(".empty-state")).toHaveCount(0);

    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        loading: false,
        messages: [
          {
            id: "u-loaded",
            role: "user",
            text: "Loaded prompt",
            timestamp: Date.now(),
          },
        ],
      }),
    });

    await expect(skeleton).toHaveCount(0);
    await expect(page.locator(".user-text")).toHaveText("Loaded prompt");

    errors.assertClean();
  });

  test("renders interleaved text and tool updates in chronological DOM order", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });

    await sendHostMessage(page, {
      type: "streamDelta",
      messageId: "a-chrono",
      delta: "First text",
    });
    await sendHostMessage(page, {
      type: "toolUpdate",
      messageId: "a-chrono",
      tool: { id: "t1", title: "Read file one", status: "completed" },
    });
    await sendHostMessage(page, {
      type: "streamDelta",
      messageId: "a-chrono",
      delta: "Second text",
    });
    await sendHostMessage(page, {
      type: "toolUpdate",
      messageId: "a-chrono",
      tool: { id: "t2", title: "Read file two", status: "completed" },
    });
    await sendHostMessage(page, {
      type: "toolUpdate",
      messageId: "a-chrono",
      tool: { id: "t1", title: "Read file one updated", status: "completed" },
    });
    await sendHostMessage(page, { type: "turnDone", messageId: "a-chrono" });

    const order = await page.locator(".assistant-body").evaluate((root) => {
      const items = Array.from(root.querySelectorAll(".md, .tool-card"));
      return items.map((el) => el.textContent?.trim() ?? "");
    });

    expect(order).toEqual([
      "First text",
      "Read file one updated",
      "Second text",
      "Read file two",
    ]);

    errors.assertClean();
  });

  test("wraps long unbroken user strings without overflow and collapses long user messages", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    const unbroken = "data:image/svg+xml;base64," + "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=".repeat(24);
    const longLines = Array.from({ length: 14 }, (_, i) => `Line ${i + 1}: payload details`).join("\n");
    const longText = `${unbroken}\n${longLines}`;
    const now = Date.now();

    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        messages: [
          {
            id: "u-short",
            role: "user",
            text: "Short prompt",
            timestamp: now,
          },
          {
            id: "u-long",
            role: "user",
            text: longText,
            timestamp: now + 1,
          },
        ],
      }),
    });

    const cards = page.locator(".msg-user .user-card");
    await expect(cards).toHaveCount(2);

    const shortCard = cards.nth(0);
    await expect(shortCard.locator(".user-toggle")).toHaveCount(0);

    const longCard = cards.nth(1);
    const wrap = longCard.locator(".user-text-wrap");
    const toggle = longCard.locator(".user-toggle");

    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveText("Show more");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    const collapsedBox = await wrap.boundingBox();
    expect(collapsedBox).not.toBeNull();
    expect(collapsedBox!.height).toBeLessThanOrEqual(165);

    const overflowCollapsed = await longCard.evaluate((el) => ({
      cardScroll: el.scrollWidth,
      cardClient: el.clientWidth,
      docScroll: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(overflowCollapsed.cardScroll).toBeLessThanOrEqual(overflowCollapsed.cardClient + 1);
    expect(overflowCollapsed.docScroll).toBeLessThanOrEqual(overflowCollapsed.viewport + 1);

    await toggle.click();
    await expect(toggle).toHaveText("Show less");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");

    const expandedBox = await wrap.boundingBox();
    expect(expandedBox).not.toBeNull();
    expect(expandedBox!.height).toBeGreaterThan(collapsedBox!.height + 50);

    const overflowExpanded = await longCard.evaluate((el) => ({
      cardScroll: el.scrollWidth,
      cardClient: el.clientWidth,
      docScroll: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(overflowExpanded.cardScroll).toBeLessThanOrEqual(overflowExpanded.cardClient + 1);
    expect(overflowExpanded.docScroll).toBeLessThanOrEqual(overflowExpanded.viewport + 1);

    await toggle.click();
    await expect(toggle).toHaveText("Show more");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const recollapsedBox = await wrap.boundingBox();
    expect(recollapsedBox!.height).toBeLessThanOrEqual(165);

    errors.assertClean();
  });

  test("omits empty .tool-meta and keeps symmetric .tool-main padding when tool has no right-side buttons", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        messages: [
          {
            id: "a-tools",
            role: "assistant",
            text: "",
            tools: [
              {
                id: "t-plain",
                title: "Run tests",
                status: "completed",
                output: "All tests passed",
              },
              {
                id: "t-loc",
                title: "Read config",
                status: "completed",
                locations: [{ path: "/Users/alice/project/src/app.ts", line: 5 }],
              },
            ],
            timestamp: Date.now(),
          },
        ],
      }),
    });

    const cards = page.locator(".tool-card");
    await expect(cards).toHaveCount(2);

    const plainCard = cards.nth(0);
    await expect(plainCard.locator(".tool-meta")).toHaveCount(0);
    const spacing = await plainCard.evaluate((card) => {
      const main = card.querySelector(".tool-main");
      if (!main) {
        throw new Error(".tool-main missing");
      }
      const cardRect = card.getBoundingClientRect();
      const mainRect = main.getBoundingClientRect();
      return {
        leftGap: mainRect.left - cardRect.left,
        rightGap: cardRect.right - mainRect.right,
      };
    });
    expect(Math.abs(spacing.leftGap - spacing.rightGap)).toBeLessThanOrEqual(1);

    const locCard = cards.nth(1);
    await expect(locCard.locator(".tool-meta")).toHaveCount(1);
    await expect(locCard.locator(".loc-btn")).toBeVisible();

    errors.assertClean();
  });

  test("renders Always allow in permission card order and posts alwaysAllow", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });
    await clearPosted(page);

    await sendHostMessage(page, {
      type: "permissionRequest",
      prompt: {
        requestId: "req-always",
        sessionId: "session-1",
        title: "Use mcp_chrome_devtools_navigate_page",
        detail: '{"url":"https://example.com"}',
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
        alwaysAllowRule: {
          scope: "mcp",
          pattern: "mcp_chrome_devtools_navigate_page",
        },
      },
    });

    const buttons = page.locator(".perm-actions button");
    await expect(buttons).toHaveText(["Allow", "Always allow", "Deny"]);
    await expect(buttons.nth(1)).toHaveAttribute(
      "title",
      "Always allow mcp_chrome_devtools_navigate_page"
    );

    await buttons.nth(1).click();
    await expect(page.locator(".perm-card")).toHaveCount(0);

    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      {
        type: "resolvePermission",
        requestId: "req-always",
        optionId: "allow",
        alwaysAllow: true,
      },
    ]);

    errors.assertClean();
  });

  test("supports Bypass permissions mode styling and 2px gap between popover items", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    const base = makeChatState();
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        modes: [
          ...base.modes,
          {
            id: "bypass",
            name: "Bypass permissions",
            description: "Auto-approve all tool, command, and MCP requests without asking.",
          },
        ],
      }),
    });
    await clearPosted(page);

    await page.locator(".model-pill").click();
    const modelItems = page.locator(".config-popover .popover-item");
    const modelBox0 = await modelItems.nth(0).boundingBox();
    const modelBox1 = await modelItems.nth(1).boundingBox();
    expect(modelBox0).not.toBeNull();
    expect(modelBox1).not.toBeNull();
    expect(modelBox1!.y - (modelBox0!.y + modelBox0!.height)).toBeGreaterThanOrEqual(
      1.5
    );

    await page.locator(".mode-pill").click();
    const modeItems = page.locator(".popover .popover-item");
    const modeBox0 = await modeItems.nth(0).boundingBox();
    const modeBox1 = await modeItems.nth(1).boundingBox();
    expect(modeBox0).not.toBeNull();
    expect(modeBox1).not.toBeNull();
    expect(modeBox1!.y - (modeBox0!.y + modeBox0!.height)).toBeGreaterThanOrEqual(
      1.5
    );

    const bypassOption = page
      .locator(".popover .popover-item")
      .filter({ hasText: "Bypass permissions" });
    await expect(bypassOption).toBeVisible();
    await expect(bypassOption).toHaveClass(/is-bypass/);
    await bypassOption.click();

    await expect(page.locator(".mode-pill")).toHaveClass(/is-bypass/);
    await expect(page.locator(".mode-pill")).toContainText("Bypass permissions");
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "setMode", modeId: "bypass" },
    ]);

    errors.assertClean();
  });

  test("queues sends during initial session load without flashing a premature user bubble", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({ loading: true, messages: [] }),
    });
    await clearPosted(page);

    await expect(page.locator(".loading-state")).toBeVisible();

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.fill("Early follow-up");
    await input.press("Enter");

    await expect(page.locator(".loading-state")).toBeVisible();
    await expect(page.locator(".stream")).toHaveCount(0);
    await expect(page.locator(".msg-user")).toHaveCount(0);
    await expect(page.getByLabel("Queued messages")).toContainText(
      "Early follow-up"
    );

    const posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: "send",
        text: "Early follow-up",
        attachments: [],
        clientId: expect.any(String),
      })
    );

    errors.assertClean();
  });

  test("handles empty first item, renumbering, bullets, parens, Tab indent, Shift+Tab mode cycling, and long list scrolling", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({ currentModeId: "default" }),
    });
    await clearPosted(page);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.click();
    await input.type("1. ");
    await input.press("Shift+Enter");
    await expect(input).toHaveValue("1. \n2. ");

    await input.type("Second");
    await input.press("Shift+Enter");
    await expect(input).toHaveValue("1. \n2. Second\n3. ");

    await input.press("Shift+Enter");
    await expect(input).toHaveValue("1. \n2. Second\n");

    await input.fill("1. First\n2. Second\n3. Third");
    await input.evaluate((el: HTMLTextAreaElement) => {
      el.focus();
      el.setSelectionRange(8, 8);
    });
    await input.press("Shift+Enter");
    await expect(input).toHaveValue("1. First\n2. \n3. Second\n4. Third");

    await input.fill("");
    await input.type("1) Alpha");
    await input.press("Shift+Enter");
    await expect(input).toHaveValue("1) Alpha\n2) ");

    await input.fill("");
    await input.type("- ");
    await input.press("Shift+Enter");
    await expect(input).toHaveValue("- \n- ");

    await input.press("Tab");
    await expect(input).toHaveValue("- \n  - ");

    await input.press("Shift+Tab");
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "setMode", modeId: "accept-edits" },
    ]);

    await input.fill("");
    await input.type("1. Item 1");
    for (let i = 2; i <= 15; i += 1) {
      await input.press("Shift+Enter");
      await input.type(`Item ${i}`);
    }
    await input.press("Shift+Enter");
    await expect(input).toHaveValue(
      `${Array.from({ length: 15 }, (_, idx) => `${idx + 1}. Item ${idx + 1}`).join("\n")}\n16. `
    );

    const scrollMetrics = await input.evaluate((el: HTMLTextAreaElement) => ({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight);
    expect(
      scrollMetrics.scrollTop + scrollMetrics.clientHeight
    ).toBeGreaterThanOrEqual(scrollMetrics.scrollHeight - 2);

    errors.assertClean();
  });

  test("renders collapsible answered card between prior and subsequent assistant messages", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    const now = Date.now();
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        running: true,
        messages: [
          {
            id: "a-before",
            role: "assistant",
            text: "Before I start, let me ask one question.",
            timestamp: now,
          },
        ],
      }),
    });
    await clearPosted(page);

    await sendHostMessage(page, {
      type: "elicitationRequest",
      prompt: {
        requestId: "elicit-answer-1",
        sessionId: "session-1",
        mode: "form",
        message: "The agent has a question.",
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              type: "string",
              title: "Which database?",
              oneOf: [
                { const: "pg", title: "PostgreSQL" },
                { const: "sqlite", title: "SQLite" },
              ],
            },
          },
          required: ["q0"],
        },
      },
    });

    const card = page.locator(".elicit-card");
    await expect(card).toBeVisible();
    await card.getByRole("radio", { name: "PostgreSQL" }).click();
    await card.getByRole("button", { name: "Submit" }).click();
    await expect(card).toHaveCount(0);

    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      {
        type: "resolveElicitation",
        requestId: "elicit-answer-1",
        action: "accept",
        content: { q0: "pg" },
      },
    ]);

    await sendHostMessage(page, {
      type: "state",
      state: makeChatState({
        running: false,
        messages: [
          {
            id: "a-before",
            role: "assistant",
            text: "Before I start, let me ask one question.",
            timestamp: now,
          },
          {
            id: "u-elicit",
            role: "user",
            text: "Which database?\nPostgreSQL",
            answers: [{ question: "Which database?", answer: "PostgreSQL" }],
            timestamp: now + 1,
          },
          {
            id: "a-after",
            role: "assistant",
            text: "Great, I will configure PostgreSQL.",
            timestamp: now + 2,
          },
        ],
      }),
    });

    const messages = page.locator(".stream .msg");
    await expect(messages).toHaveCount(3);
    await expect(messages.nth(0)).toHaveClass(/msg-assistant/);
    await expect(messages.nth(0)).toContainText(
      "Before I start, let me ask one question."
    );

    const answerMsg = messages.nth(1);
    await expect(answerMsg).toHaveClass(/msg-answer/);
    await expect(answerMsg.locator(".answer-card")).toBeVisible();
    await expect(answerMsg.locator(".user-card")).toHaveCount(0);

    const head = answerMsg.locator(".answer-head");
    await expect(head).toHaveAttribute("aria-expanded", "false");
    await expect(answerMsg.locator(".answer-label")).toHaveText("Answered");
    await expect(answerMsg.locator(".answer-summary")).toHaveText("PostgreSQL");
    await expect(answerMsg.locator(".answer-count")).toHaveCount(0);
    await expect(answerMsg.locator(".answer-list")).toHaveCount(0);

    await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "true");
    await expect(answerMsg.locator(".answer-summary")).toHaveCount(0);
    const rows = answerMsg.locator(".answer-row");
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0).locator(".answer-q")).toHaveText("Which database?");
    await expect(rows.nth(0).locator(".answer-a")).toHaveText("PostgreSQL");

    await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "false");
    await expect(answerMsg.locator(".answer-list")).toHaveCount(0);
    await expect(answerMsg.locator(".answer-summary")).toHaveText("PostgreSQL");

    await expect(messages.nth(2)).toHaveClass(/msg-assistant/);
    await expect(messages.nth(2)).toContainText(
      "Great, I will configure PostgreSQL."
    );

    errors.assertClean();
  });

  test("expands multi-question answered card with stacked rows and zero overflow at 480px and 820px", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await page.setViewportSize({ width: 480, height: 700 });
    await mountWebview(page, "chat", "dark");
    const longAnswer =
      "Use pooling with https://db.internal.example.com/very-long-unbroken-segment-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa and retry on transient network failures.";
    const now = Date.now();

    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        messages: [
          {
            id: "a-1",
            role: "assistant",
            text: "Please answer these setup questions.",
            timestamp: now,
          },
          {
            id: "u-answers",
            role: "user",
            text: "",
            answers: [
              { question: "Which database?", answer: "PostgreSQL" },
              { question: "Enable migrations?", answer: "Yes" },
              { question: "Connection notes?", answer: longAnswer },
            ],
            timestamp: now + 1,
          },
          {
            id: "a-2",
            role: "assistant",
            text: "Applying those settings now.",
            timestamp: now + 2,
          },
        ],
      }),
    });

    await expect(page.locator(".user-card")).toHaveCount(0);

    const card = page.locator(".answer-card");
    const head = card.locator(".answer-head");
    await expect(card).toBeVisible();
    await expect(head).toHaveAttribute("aria-expanded", "false");
    await expect(card.locator(".answer-list")).toHaveCount(0);
    await expect(card.locator(".answer-count")).toHaveText("3 questions");
    await expect(card.locator(".answer-summary")).toHaveText(
      `PostgreSQL · Yes · ${longAnswer}`
    );

    const collapsedOverflow = await card.evaluate((el) => ({
      cardScroll: el.scrollWidth,
      cardClient: el.clientWidth,
      docScroll: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(collapsedOverflow.cardScroll).toBeLessThanOrEqual(
      collapsedOverflow.cardClient + 1
    );
    expect(collapsedOverflow.docScroll).toBeLessThanOrEqual(
      collapsedOverflow.viewport + 1
    );

    await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "true");
    await expect(card.locator(".answer-summary")).toHaveCount(0);

    const rows = card.locator(".answer-row");
    await expect(rows).toHaveCount(3);

    for (let i = 0; i < 3; i += 1) {
      const qBox = await rows.nth(i).locator(".answer-q").boundingBox();
      const aBox = await rows.nth(i).locator(".answer-a").boundingBox();
      expect(qBox).not.toBeNull();
      expect(aBox).not.toBeNull();
      expect(aBox!.y).toBeGreaterThan(qBox!.y);
    }

    for (const width of [480, 820]) {
      await page.setViewportSize({ width, height: 700 });
      const overflow = await card.evaluate((el) => ({
        cardScroll: el.scrollWidth,
        cardClient: el.clientWidth,
        docScroll: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
      }));
      expect(overflow.cardScroll).toBeLessThanOrEqual(overflow.cardClient + 1);
      expect(overflow.docScroll).toBeLessThanOrEqual(overflow.viewport + 1);
    }

    await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "false");
    await expect(card.locator(".answer-list")).toHaveCount(0);

    errors.assertClean();
  });

  test("sends queued message immediately via Send now without overflow at 480px", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await page.setViewportSize({ width: 480, height: 700 });
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        running: true,
        queued: [
          {
            id: "q-1",
            text: "Very long queued follow-up prompt that should truncate cleanly at narrow 480px viewport width without causing horizontal overflow",
            attachments: [],
          },
          {
            id: "q-2",
            text: "Second queued prompt",
            attachments: [],
          },
        ],
      }),
    });
    await clearPosted(page);

    const rows = page.locator(".queued-row");
    await expect(rows).toHaveCount(2);

    const overflow = await rows.nth(0).evaluate((el) => ({
      rowScroll: el.scrollWidth,
      rowClient: el.clientWidth,
      docScroll: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(overflow.rowScroll).toBeLessThanOrEqual(overflow.rowClient + 1);
    expect(overflow.docScroll).toBeLessThanOrEqual(overflow.viewport + 1);

    await rows.nth(0).getByRole("button", { name: "Send now" }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toContainText("Second queued prompt");
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "sendQueuedNow", id: "q-1" },
    ]);

    errors.assertClean();
  });

  test("handles keyboard Cut/Copy across Latin and Russian layouts and composer context menu", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });
    await clearPosted(page);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.fill("Hello world");
    await input.evaluate((el: HTMLTextAreaElement) => {
      el.focus();
      el.setSelectionRange(6, 11);
    });
    await input.press("Control+KeyX");
    await expect(input).toHaveValue("Hello ");
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "copyText", text: "world" },
    ]);

    await clearPosted(page);
    await input.fill("Привет мир");
    await input.evaluate((el: HTMLTextAreaElement) => {
      el.focus();
      el.setSelectionRange(7, 10);
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ч",
          code: "KeyX",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
    });
    await expect(input).toHaveValue("Привет ");
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "copyText", text: "мир" },
    ]);

    await clearPosted(page);
    await input.fill("Alpha Beta");
    await input.evaluate((el: HTMLTextAreaElement) => {
      el.focus();
      el.setSelectionRange(0, 5);
    });
    await input.click({ button: "right", position: { x: 10, y: 10 } });
    const menu = page.locator(".file-menu");
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Cut" }).click();
    await expect(menu).toHaveCount(0);
    await expect(input).toHaveValue(" Beta");
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "copyText", text: "Alpha" },
    ]);

    await clearPosted(page);
    await input.evaluate((el: HTMLTextAreaElement) => {
      el.focus();
      el.setSelectionRange(0, 0);
      const rect = el.getBoundingClientRect();
      el.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 12,
          clientY: rect.top + 10,
        })
      );
    });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Cut" })).toBeDisabled();
    await expect(menu.getByRole("menuitem", { name: "Copy" })).toBeDisabled();
    await menu.getByRole("menuitem", { name: "Paste" }).click();
    await expect(menu).toHaveCount(0);
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "readClipboard" },
    ]);

    await sendHostMessage(page, { type: "clipboardText", text: "Gamma" });
    await expect(input).toHaveValue("Gamma Beta");

    await input.click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Select all" }).click();
    await expect(menu).toHaveCount(0);
    const sel = await input.evaluate((el: HTMLTextAreaElement) => ({
      start: el.selectionStart,
      end: el.selectionEnd,
    }));
    expect(sel).toEqual({ start: 0, end: 10 });

    errors.assertClean();
  });

  test("opens link, tool location, and selection context menus from messages", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        revealLabel: "Reveal in Finder",
        messages: [
          {
            id: "u-sel",
            role: "user",
            text: "Check this snippet",
            selection: {
              filePath: "/Users/alice/project/src/main.ts",
              fileName: "main.ts",
              startLine: 1,
              endLine: 4,
              lineCount: 4,
              text: "export {}",
              languageId: "typescript",
            },
            timestamp: Date.now(),
          },
          {
            id: "a-links",
            role: "assistant",
            text: "Visit [Docs](https://example.com/docs) for details.",
            tools: [
              {
                id: "t-loc",
                title: "Read index.ts",
                status: "completed",
                locations: [{ path: "/Users/alice/project/src/index.ts", line: 9 }],
              },
            ],
            timestamp: Date.now() + 1,
          },
        ],
      }),
    });
    await clearPosted(page);

    const extLink = page.locator('.md a[href="https://example.com/docs"]');
    const menu = page.locator(".file-menu");
    await extLink.click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Open link" }).click();
    await expect(menu).toHaveCount(0);

    await extLink.click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Copy link" }).click();
    await expect(menu).toHaveCount(0);

    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "openUrl", url: "https://example.com/docs" },
      { type: "copyText", text: "https://example.com/docs" },
    ]);

    await clearPosted(page);
    await page.locator(".loc-btn").click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Copy path" }).click();
    await expect(menu).toHaveCount(0);

    await page.locator(".msg-user .sel-chip").click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Copy path" }).click();
    await expect(menu).toHaveCount(0);

    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "copyFilePath", path: "/Users/alice/project/src/index.ts" },
      { type: "copyFilePath", path: "/Users/alice/project/src/main.ts" },
    ]);

    await clearPosted(page);
    await page.locator(".msg-user .user-text").evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await page.locator(".msg-user .user-text").click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Copy" }).click();
    await expect(menu).toHaveCount(0);
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "copyText", text: "Check this snippet" },
    ]);

    errors.assertClean();
  });

  test("copies images from right-click context menu and Lightbox with Copied feedback", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    const pngBase64 = Buffer.from(ONE_PIXEL_PNG).toString("base64");
    const pngDataUrl = `data:image/png;base64,${pngBase64}`;

    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        revealLabel: "Reveal in Finder",
        messages: [
          {
            id: "a-img-copy",
            role: "assistant",
            text: "Preview:\n\n![shot](/tmp/shot.png)",
            timestamp: Date.now(),
          },
        ],
      }),
    });
    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/shot.png",
      dataUrl: pngDataUrl,
    });
    await clearPosted(page);

    const img = page.locator('.md img[data-local-src="/tmp/shot.png"]');
    const menu = page.locator(".file-menu");
    await img.click({ button: "right" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Open in editor" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Reveal in Finder" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Copy path" })).toBeVisible();
    await menu.getByRole("menuitem", { name: "Copy image" }).click();
    await expect(menu).toHaveCount(0);

    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string }> };
      return Boolean(w.__posted?.some((m) => m.type === "copyImage"));
    });
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "copyImage", dataUrl: pngDataUrl, filePath: "/tmp/shot.png" },
    ]);

    await clearPosted(page);
    await img.click();
    const lightbox = page.locator(".lightbox");
    await expect(lightbox).toBeVisible();
    const copyBtn = lightbox.locator(".lightbox-btn");
    await expect(copyBtn).toHaveText("Copy image");
    await copyBtn.click();

    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string }> };
      return Boolean(w.__posted?.some((m) => m.type === "copyImage"));
    });
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "resolveImage", src: "/tmp/shot.png", epoch: 1 },
      { type: "copyImage", dataUrl: pngDataUrl, filePath: "/tmp/shot.png" },
    ]);

    await sendHostMessage(page, { type: "imageCopied", ok: true });
    await expect(copyBtn).toHaveText("Copied");

    await page.keyboard.press("Escape");
    await expect(lightbox).toHaveCount(0);

    errors.assertClean();
  });

  test("optimistically queues or sends immediately while running based on queueBehavior", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        running: true,
        queueBehavior: "queue",
        messages: [
          { id: "u-1", role: "user", text: "Initial prompt", timestamp: Date.now() },
        ],
      }),
    });
    await clearPosted(page);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.fill("Wait your turn");
    await input.press("Enter");

    await expect(page.locator(".queued-row")).toHaveCount(1);
    await expect(page.locator(".queued-row")).toContainText("Wait your turn");
    await expect(page.locator(".msg-user")).toHaveCount(1);

    await sendHostMessage(page, {
      type: "state",
      state: makeChatState({
        running: true,
        queueBehavior: "interrupt",
        messages: [
          { id: "u-1", role: "user", text: "Initial prompt", timestamp: Date.now() },
        ],
      }),
    });
    await clearPosted(page);

    await input.fill("Stop and do this now");
    await input.press("Enter");

    await expect(page.locator(".queued-row")).toHaveCount(0);
    await expect(page.locator(".msg-user")).toHaveCount(2);
    await expect(page.locator(".msg-user").nth(1)).toContainText(
      "Stop and do this now"
    );

    await sendHostMessage(page, {
      type: "state",
      state: makeChatState({
        running: true,
        messages: [
          { id: "u-1", role: "user", text: "Initial prompt", timestamp: Date.now() },
        ],
      }),
    });
    await clearPosted(page);

    await input.fill("Default immediate send");
    await input.press("Enter");

    await expect(page.locator(".queued-row")).toHaveCount(0);
    await expect(page.locator(".msg-user")).toHaveCount(2);
    await expect(page.locator(".msg-user").nth(1)).toContainText(
      "Default immediate send"
    );

    errors.assertClean();
  });

  test("rolls back Settings pill and offers Reload window when updateSetting fails", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState(),
    });
    await clearPosted(page);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.click();
    await input.fill("/settings");
    await input.press("Enter");

    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect(dialog).toBeVisible();

    const persistedSettings = {
      defaultMode: "auto",
      queueBehavior: "queue" as const,
      notifications: true,
      maskSensitiveData: false,
      useProxy: false,
      proxyEnvPath: "",
      binaryPath: "agy",
    };

    await sendHostMessage(page, {
      type: "modalData",
      data: {
        kind: "settings",
        settings: persistedSettings,
        settingsPath: "/Users/alice/.gemini/antigravity/settings.json",
        mcpConfigPath: "/Users/alice/.gemini/antigravity/mcp_config.json",
      },
    });

    const queueBtn = dialog.getByRole("button", { name: "Queue", exact: true });
    const immediateBtn = dialog.getByRole("button", {
      name: "Send immediately",
      exact: true,
    });
    await expect(queueBtn).toHaveClass(/active/);
    await expect(immediateBtn).not.toHaveClass(/active/);

    await clearPosted(page);
    await immediateBtn.click();
    await expect(immediateBtn).toHaveClass(/active/);
    await expect(queueBtn).not.toHaveClass(/active/);
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "updateSetting", key: "queueBehavior", value: "interrupt" },
    ]);

    await sendHostMessage(page, {
      type: "modalData",
      data: {
        kind: "settings",
        settings: persistedSettings,
        settingsPath: "/Users/alice/.gemini/antigravity/settings.json",
        mcpConfigPath: "/Users/alice/.gemini/antigravity/mcp_config.json",
      },
    });
    await sendHostMessage(page, {
      type: "modalError",
      kind: "settings",
      message:
        "Reload the VS Code window to register this setting after updating Agy Code.",
      action: "reloadWindow",
    });

    await expect(queueBtn).toHaveClass(/active/);
    await expect(immediateBtn).not.toHaveClass(/active/);

    const alert = dialog.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(
      "Reload the VS Code window to register this setting after updating Agy Code."
    );
    const reloadBtn = alert.getByRole("button", {
      name: "Reload window",
      exact: true,
    });
    await expect(reloadBtn).toBeVisible();

    await clearPosted(page);
    await reloadBtn.click();
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "reloadWindow" },
    ]);

    errors.assertClean();
  });

  test("aligns optimistic queued clientId with Send now before host state arrives", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        running: true,
        queueBehavior: "queue",
        messages: [
          {
            id: "u-1",
            role: "user",
            text: "Initial task",
            timestamp: Date.now(),
          },
          {
            id: "a-1",
            role: "assistant",
            text: "Working on initial task",
            streaming: true,
            timestamp: Date.now(),
          },
        ],
      }),
    });
    await clearPosted(page);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.fill("Urgent follow-up");
    await input.press("Enter");

    const row = page.locator(".queued-row");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Urgent follow-up");

    const postedAfterSend = await getPosted<ChatToHostMessage>(page);
    const sendMsg = postedAfterSend.find((m) => m.type === "send");
    expect(sendMsg).toBeDefined();
    expect(sendMsg?.type === "send" ? sendMsg.clientId : "").toMatch(/^q-/);
    const clientId = sendMsg && sendMsg.type === "send" ? sendMsg.clientId : "";

    await clearPosted(page);
    await row.getByRole("button", { name: "Send now" }).click();
    await expect(row).toHaveCount(0);
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "sendQueuedNow", id: clientId },
    ]);

    await sendHostMessage(page, {
      type: "state",
      state: makeChatState({
        running: true,
        queueBehavior: "interrupt",
        messages: [
          {
            id: "u-1",
            role: "user",
            text: "Initial task",
            timestamp: Date.now(),
          },
          {
            id: "a-1",
            role: "assistant",
            text: "Partial response",
            streaming: true,
            timestamp: Date.now(),
          },
        ],
      }),
    });
    await clearPosted(page);

    await input.fill("Steer now");
    await input.press("Enter");

    await expect(page.locator(".queued-row")).toHaveCount(0);
    const msgs = page.locator(".stream .msg");
    await expect(msgs).toHaveCount(4);
    await expect(msgs.nth(1).locator(".stream-indicator")).toHaveCount(0);
    await expect(msgs.nth(2)).toContainText("Steer now");
    await expect(msgs.nth(3).locator(".stream-indicator")).toBeVisible();

    errors.assertClean();
  });

  test("shows error banner on non-turn error without stopping active running state", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        running: true,
        messages: [
          {
            id: "u-1",
            role: "user",
            text: "Keep streaming",
            timestamp: Date.now(),
          },
          {
            id: "a-1",
            role: "assistant",
            text: "Streaming answer",
            streaming: true,
            timestamp: Date.now(),
          },
        ],
      }),
    });
    await clearPosted(page);

    await sendHostMessage(page, {
      type: "error",
      message: "Mode switch failed",
    });

    const banner = page.locator(".error-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Mode switch failed");
    await expect(
      page.getByRole("button", { name: "Stop generation" })
    ).toBeVisible();
    await expect(page.locator(".stream-indicator")).toBeVisible();

    errors.assertClean();
  });

  test("cancels pending elicitation on Escape from focused composer without cancelling the turn", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({ running: true }),
    });
    await clearPosted(page);

    await sendHostMessage(page, {
      type: "elicitationRequest",
      prompt: {
        requestId: "elicit-composer-esc",
        sessionId: "session-1",
        mode: "form",
        message: "Choose an option",
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              type: "string",
              title: "Target",
              oneOf: [
                { const: "a", title: "Option A" },
                { const: "b", title: "Option B" },
              ],
            },
          },
          required: ["q0"],
        },
      },
    });

    const card = page.locator(".elicit-card");
    await expect(card).toBeVisible();

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.focus();
    await input.press("Escape");

    await expect(card).toHaveCount(0);
    const posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toEqual([
      {
        type: "resolveElicitation",
        requestId: "elicit-composer-esc",
        action: "cancel",
      },
    ]);
    expect(posted.some((m) => m.type === "cancel")).toBe(false);

    errors.assertClean();
  });

  test("clears Writing indicator from all streaming assistant messages on turnDone", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        running: true,
        messages: [
          {
            id: "u-1",
            role: "user",
            text: "Start task",
            timestamp: 1,
          },
          {
            id: "a-1",
            role: "assistant",
            text: "First part",
            timestamp: 2,
            streaming: true,
          },
          {
            id: "u-2",
            role: "user",
            text: "Follow-up",
            timestamp: 3,
          },
          {
            id: "a-2",
            role: "assistant",
            text: "Second part",
            timestamp: 4,
            streaming: true,
          },
        ],
      }),
    });

    await expect(page.locator(".stream-indicator")).toHaveCount(2);
    await expect(page.locator(".stream-label")).toHaveText([
      "Writing…",
      "Writing…",
    ]);

    await sendHostMessage(page, { type: "turnDone", messageId: "a-2" });
    await expect(page.locator(".stream-indicator")).toHaveCount(0);

    errors.assertClean();
  });

  test("revalidates local images with version, epoch, lightbox copy/error/recovery, and init reset", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");

    const svgDataUrl = (fill: string) =>
      `data:image/svg+xml;base64,${Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect fill="${fill}" width="4" height="4"/></svg>`,
      ).toString("base64")}`;

    const v1 = svgDataUrl("#ff0000");
    const v2 = svgDataUrl("#00ff00");
    const v3 = svgDataUrl("#0000ff");

    const baseState = makeChatState({
      messages: [
        {
          id: "a-revalidate",
          role: "assistant",
          text: "Inline:\n\n![shot](/tmp/shot.png)\n\nSee [card.png](/tmp/card.png).",
          timestamp: Date.now(),
        },
      ],
    });

    await sendHostMessage(page, { type: "init", state: baseState });

    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string }> };
      return (w.__posted ?? []).filter((m) => m.type === "resolveImage").length >= 2;
    });

    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/shot.png",
      dataUrl: v1,
      version: "1000:10",
      epoch: 1,
    });
    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/card.png",
      dataUrl: v1,
      version: "1500:10",
      epoch: 1,
    });

    const mdImg = page.locator('.md img[data-local-src="/tmp/shot.png"]');
    const cardImg = page.locator('.msg-images .msg-image-card[data-image-path="/tmp/card.png"] img');
    await expect(mdImg).toHaveAttribute("src", v1);
    await expect(cardImg).toHaveAttribute("src", v1);

    await clearPosted(page);
    await sendHostMessage(page, { type: "turnDone", messageId: "a-revalidate" });

    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string }> };
      return (w.__posted ?? []).filter((m) => m.type === "resolveImage").length >= 2;
    });
    expect(await getPosted<ChatToHostMessage>(page)).toEqual(
      expect.arrayContaining([
        { type: "resolveImage", src: "/tmp/shot.png", version: "1000:10", epoch: 1 },
        { type: "resolveImage", src: "/tmp/card.png", version: "1500:10", epoch: 1 },
      ]),
    );

    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/shot.png",
      dataUrl: v2,
      version: "2000:12",
      epoch: 1,
    });
    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/card.png",
      version: "9999:99",
      unchanged: true,
      epoch: 1,
    });

    await expect(mdImg).toHaveAttribute("src", v2);
    await expect(cardImg).toHaveAttribute("src", v1);

    await clearPosted(page);
    await mdImg.click();
    const lightbox = page.locator(".lightbox");
    await expect(lightbox).toBeVisible();
    await expect(lightbox.locator("img")).toHaveAttribute("src", v2);

    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string }> };
      return (w.__posted ?? []).some((m) => m.type === "resolveImage");
    });
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "resolveImage", src: "/tmp/shot.png", version: "2000:12", epoch: 1 },
    ]);

    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/shot.png",
      dataUrl: v3,
      version: "3000:14",
      epoch: 1,
    });
    await expect(lightbox.locator("img")).toHaveAttribute("src", v3);
    await expect(mdImg).toHaveAttribute("src", v3);

    await clearPosted(page);
    await lightbox.locator(".lightbox-btn").click();
    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string }> };
      return (w.__posted ?? []).some((m) => m.type === "copyImage");
    });
    const copyV3 = (await getPosted<ChatToHostMessage>(page)).find(
      (m): m is Extract<ChatToHostMessage, { type: "copyImage" }> =>
        m.type === "copyImage",
    );
    expect(copyV3?.filePath).toBe("/tmp/shot.png");
    expect(copyV3?.dataUrl).toMatch(/^data:image\/png;base64,/);

    const v2PngDataUrl = await page.evaluate(
      (src) =>
        new Promise<string>((resolve) => {
          const el = new Image();
          el.onload = () => {
            const c = document.createElement("canvas");
            c.width = el.naturalWidth;
            c.height = el.naturalHeight;
            c.getContext("2d")?.drawImage(el, 0, 0);
            resolve(c.toDataURL("image/png"));
          };
          el.src = src;
        }),
      v2,
    );
    expect(copyV3?.dataUrl).not.toBe(v2PngDataUrl);

    await clearPosted(page);
    await sendHostMessage(page, { type: "turnDone", messageId: "a-revalidate" });
    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string }> };
      return (w.__posted ?? []).filter((m) => m.type === "resolveImage").length >= 2;
    });
    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/shot.png",
      error: "ENOENT: no such file",
      epoch: 1,
    });
    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/card.png",
      unchanged: true,
      epoch: 1,
    });

    await expect(lightbox.locator(".lightbox-error")).toHaveText(
      "ENOENT: no such file",
    );
    await expect(lightbox.locator(".lightbox-stage img")).toHaveCount(0);
    await expect(lightbox.locator(".lightbox-btn")).toHaveCount(0);
    await expect(mdImg).toHaveClass(/is-broken/);

    await clearPosted(page);
    await sendHostMessage(page, { type: "turnDone", messageId: "a-revalidate" });
    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string }> };
      return (w.__posted ?? []).filter((m) => m.type === "resolveImage").length >= 2;
    });
    expect(await getPosted<ChatToHostMessage>(page)).toEqual(
      expect.arrayContaining([
        { type: "resolveImage", src: "/tmp/shot.png", epoch: 1 },
        { type: "resolveImage", src: "/tmp/card.png", version: "1500:10", epoch: 1 },
      ]),
    );

    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/shot.png",
      dataUrl: v2,
      version: "4000:12",
      epoch: 1,
    });
    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/card.png",
      unchanged: true,
      epoch: 1,
    });

    await expect(lightbox.locator(".lightbox-error")).toHaveCount(0);
    await expect(lightbox.locator("img")).toHaveAttribute("src", v2);
    await expect(lightbox.locator(".lightbox-btn")).toBeVisible();
    await expect(mdImg).toHaveAttribute("src", v2);
    await expect(mdImg).not.toHaveClass(/is-broken/);

    await page.keyboard.press("Escape");
    await expect(lightbox).toHaveCount(0);

    await clearPosted(page);
    await sendHostMessage(page, { type: "init", state: baseState });
    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string }> };
      return (w.__posted ?? []).filter((m) => m.type === "resolveImage").length >= 2;
    });
    expect(await getPosted<ChatToHostMessage>(page)).toEqual(
      expect.arrayContaining([
        { type: "resolveImage", src: "/tmp/shot.png", epoch: 2 },
        { type: "resolveImage", src: "/tmp/card.png", epoch: 2 },
      ]),
    );

    await clearPosted(page);
    await sendHostMessage(page, { type: "turnDone", messageId: "a-revalidate" });

    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/shot.png",
      dataUrl: v1,
      version: "1000:10",
      epoch: 1,
    });
    await expect(mdImg).not.toHaveAttribute("src", v1);

    await sendHostMessage(page, {
      type: "imageResolved",
      src: "/tmp/shot.png",
      dataUrl: v3,
      version: "5000:14",
      epoch: 2,
    });
    await expect(mdImg).toHaveAttribute("src", v3);

    await page.waitForFunction(() => {
      const w = window as unknown as { __posted?: Array<{ type?: string; src?: string }> };
      return (w.__posted ?? []).some(
        (m) => m.type === "resolveImage" && m.src === "/tmp/shot.png",
      );
    });
    expect(await getPosted<ChatToHostMessage>(page)).toEqual([
      { type: "resolveImage", src: "/tmp/shot.png", version: "5000:14", epoch: 2 },
    ]);

    errors.assertClean();
  });

  test("renders --- visual horizontal divider in composer with single-Backspace removal, scroll sync, and user message divider", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });
    await clearPosted(page);

    const input = page.getByPlaceholder("Ask Agy Code...");
    const mirror = page.locator(".composer-mirror");

    await input.click();
    await input.type("Hello");
    await expect(mirror).toHaveCount(0);
    await expect(input).not.toHaveClass(/has-divider/);

    await input.press("Shift+Enter");
    await input.type("---");
    await expect(input).toHaveValue("Hello\n---");
    await expect(mirror).toBeVisible();
    await expect(mirror.locator(".mirror-divider")).toHaveCount(1);
    await expect(input).toHaveClass(/has-divider/);

    await input.type("-");
    await expect(mirror).toHaveCount(0);
    await expect(input).not.toHaveClass(/has-divider/);

    await input.press("Backspace");
    await expect(input).toHaveValue("Hello\n---");
    await expect(mirror).toBeVisible();

    await input.press("Backspace");
    await expect(input).toHaveValue("Hello\n");
    await expect(mirror).toHaveCount(0);
    await expect(input).not.toHaveClass(/has-divider/);

    await input.type("---");
    await input.press("Shift+Enter");
    await input.type("World");
    await expect(input).toHaveValue("Hello\n---\nWorld");
    await expect(mirror.locator(".mirror-divider")).toHaveCount(1);

    await input.press("Enter");
    await expect(input).toHaveValue("");
    await expect(mirror).toHaveCount(0);

    const posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: "send",
        text: "Hello\n---\nWorld",
      }),
    );

    const userText = page.locator(".msg-user .user-text");
    await expect(userText.locator("hr.user-divider")).toHaveCount(1);
    await expect(userText.locator(".user-segment")).toHaveText([
      "Hello",
      "World",
    ]);

    const manyLines = Array.from({ length: 16 }, (_, idx) =>
      idx === 8 ? "---" : `Line ${idx + 1} with enough content to stay aligned`,
    ).join("\n");
    await input.fill(manyLines);
    await expect(mirror).toBeVisible();
    await expect(mirror.locator(".mirror-divider")).toHaveCount(1);

    const metrics = await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>("textarea");
      const mr = document.querySelector<HTMLDivElement>(".composer-mirror");
      if (!ta || !mr) {
        throw new Error("composer elements missing");
      }
      ta.scrollTop = 60;
      ta.dispatchEvent(new Event("scroll"));
      return {
        taClientWidth: ta.clientWidth,
        mrWidth: Math.round(mr.getBoundingClientRect().width),
        taScrollHeight: ta.scrollHeight,
        mrScrollHeight: mr.scrollHeight,
        taScrollTop: ta.scrollTop,
        mrScrollTop: mr.scrollTop,
      };
    });

    expect(Math.abs(metrics.taClientWidth - metrics.mrWidth)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics.taScrollHeight - metrics.mrScrollHeight)).toBeLessThanOrEqual(2);
    expect(metrics.mrScrollTop).toBe(metrics.taScrollTop);

    await input.fill("");
    await expect(mirror).toHaveCount(0);
    await clearPosted(page);
    await input.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Paste" }).click();
    const pasteReq = (await getPosted<ChatToHostMessage>(page)).find(
      (m): m is Extract<ChatToHostMessage, { type: "readClipboard" }> =>
        m.type === "readClipboard",
    );
    expect(pasteReq).toBeDefined();
    await sendHostMessage(page, {
      type: "clipboardText",
      text: "Top\r\n---\r\nBottom",
    });
    await expect(input).toHaveValue("Top\n---\nBottom");
    await expect(mirror.locator(".mirror-divider")).toHaveCount(1);

    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        messages: [
          {
            id: "u-crlf",
            role: "user",
            text: "First\r\n---\r\nSecond",
            timestamp: 1,
          },
          {
            id: "u-sym",
            role: "user",
            text: "a\n\n---\n\nb",
            timestamp: 2,
          },
        ],
      }),
    });

    const userTexts = page.locator(".msg-user .user-text");
    await expect(userTexts).toHaveCount(2);

    const crlfMsg = userTexts.nth(0);
    await expect(crlfMsg.locator("hr.user-divider")).toHaveCount(1);
    await expect(crlfMsg.locator(".user-segment")).toHaveText([
      "First",
      "Second",
    ]);

    const symMsg = userTexts.nth(1);
    await expect(symMsg.locator("hr.user-divider")).toHaveCount(1);
    await expect(symMsg.locator(".user-segment")).toHaveText(["a", "b"]);
    const gaps = await symMsg.evaluate((el) => {
      const segs = el.querySelectorAll<HTMLElement>(".user-segment");
      const hr = el.querySelector<HTMLElement>("hr.user-divider");
      if (segs.length !== 2 || !hr) {
        throw new Error("expected two segments and divider");
      }
      const r0 = segs[0].getBoundingClientRect();
      const rHr = hr.getBoundingClientRect();
      const r1 = segs[1].getBoundingClientRect();
      return {
        top: rHr.top - r0.bottom,
        bottom: r1.top - rHr.bottom,
      };
    });
    expect(Math.abs(gaps.top - gaps.bottom)).toBeLessThanOrEqual(1);

    errors.assertClean();
  });

  test("dismisses stuck drop overlay via Escape, mousemove, and pointerdown without cancelling active turn", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        running: true,
        messages: [
          { id: "u-1", role: "user", text: "Keep running", timestamp: Date.now() },
        ],
      }),
    });
    await clearPosted(page);

    async function triggerStuckFileDrag(): Promise<void> {
      await page.evaluate(() => {
        const target = document.querySelector(".chat-shell");
        if (!target) {
          throw new Error("chat-shell missing");
        }
        const dt = new DataTransfer();
        dt.items.add(new File(["hello"], "stuck.txt", { type: "text/plain" }));
        target.dispatchEvent(
          new DragEvent("dragenter", {
            dataTransfer: dt,
            bubbles: true,
            cancelable: true,
          })
        );
        target.dispatchEvent(
          new DragEvent("dragover", {
            dataTransfer: dt,
            bubbles: true,
            cancelable: true,
          })
        );
      });
    }

    await triggerStuckFileDrag();
    await expect(page.locator(".drop-overlay")).toBeVisible();
    await expect(page.getByText("Esc to dismiss")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page.locator(".drop-overlay")).toHaveCount(0);
    const afterEsc = await getPosted<ChatToHostMessage>(page);
    expect(afterEsc.some((m) => m.type === "cancel")).toBe(false);

    await triggerStuckFileDrag();
    await expect(page.locator(".drop-overlay")).toBeVisible();
    await page.evaluate(() => {
      window.dispatchEvent(
        new MouseEvent("mousemove", { bubbles: true, buttons: 0 })
      );
    });
    await expect(page.locator(".drop-overlay")).toHaveCount(0);

    await triggerStuckFileDrag();
    await expect(page.locator(".drop-overlay")).toBeVisible();
    await page.evaluate(() => {
      window.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, buttons: 1 })
      );
    });
    await expect(page.locator(".drop-overlay")).toHaveCount(0);

    await dropTextFile(page, "notes.txt", "attached after recovery");
    await expect(page.locator(".drop-overlay")).toHaveCount(0);
    await expect(
      page.locator(".att-pill", { hasText: "notes.txt" })
    ).toBeVisible();

    errors.assertClean();
  });

  test("renders AuthCard for browser/code/error/idle states and exposes /login slash command", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });
    await clearPosted(page);

    const input = page.getByPlaceholder("Ask Agy Code...");
    await input.fill("/auth");
    const listbox = page.getByRole("listbox", { name: "Slash commands" });
    await expect(listbox).toBeVisible();
    await expect(listbox).toContainText("/login");
    await expect(listbox).toContainText("Sign in to Antigravity in browser");
    await input.press("Escape");

    await sendHostMessage(page, {
      type: "authState",
      auth: {
        status: "required",
        message: "RPC error -32000: Authentication required",
      },
    });
    const card = page.locator(".auth-card");
    await expect(card).toBeVisible();
    await expect(
      card.getByRole("heading", { name: "Sign in to Antigravity" })
    ).toBeVisible();
    await expect(card.locator(".auth-note")).toHaveCount(0);

    await card
      .getByRole("button", { name: "Continue with Google in browser" })
      .click();
    let posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual({ type: "startLogin", mode: "browser" });

    await clearPosted(page);
    const oauthUrl = "https://accounts.google.com/o/oauth2/auth?state=abc";
    await sendHostMessage(page, {
      type: "authState",
      auth: {
        status: "waiting",
        mode: "browser",
        url: oauthUrl,
      },
    });
    await expect(
      card.getByText("Waiting for sign-in to complete in your browser...")
    ).toBeVisible();
    await card.getByRole("button", { name: "Open in browser" }).click();
    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual({ type: "openUrl", url: oauthUrl });

    await clearPosted(page);
    await sendHostMessage(page, {
      type: "authState",
      auth: {
        status: "waiting",
        mode: "code",
        url: oauthUrl,
      },
    });
    const codeInput = card.getByPlaceholder(
      "Paste authorization code or callback URL"
    );
    const submitBtn = card.getByRole("button", { name: "Submit code" });
    await expect(submitBtn).toBeDisabled();
    await codeInput.fill("4/0A-auth-code-123");
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();
    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual({
      type: "submitAuthCode",
      code: "4/0A-auth-code-123",
    });

    await clearPosted(page);
    await sendHostMessage(page, {
      type: "authState",
      auth: {
        status: "error",
        mode: "browser",
        message: "Browser sign-in timed out.",
      },
    });
    await expect(card.getByRole("alert")).toHaveText(
      "Browser sign-in timed out."
    );
    await card.getByRole("button", { name: "Try again" }).click();
    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual({ type: "startLogin", mode: "browser" });

    await sendHostMessage(page, {
      type: "authState",
      auth: { status: "idle" },
    });
    await expect(card).toHaveCount(0);
    await expect(page.locator(".empty-state .brand-mark")).toBeVisible();

    await sendHostMessage(page, {
      type: "state",
      state: makeChatState({
        messages: [
          { id: "u-1", role: "user", text: "Existing message", timestamp: 1 },
        ],
      }),
    });
    await sendHostMessage(page, {
      type: "authState",
      auth: { status: "required" },
    });
    await expect(page.locator(".banner-wrap .auth-card")).toBeVisible();
    await expect(page.locator(".user-text")).toHaveText("Existing message");

    errors.assertClean();
  });

  test("windowed history loads earlier messages on scroll and click with exact scroll preservation", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");

    const makeHistoryMessages = (start: number, count: number) =>
      Array.from({ length: count }, (_, offset) => {
        const idx = start + offset;
        return {
          id: `hist-${idx}`,
          role: (idx % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
          text: `History entry #${idx} — line 1\nHistory entry #${idx} — line 2`,
          timestamp: 10_000 + idx,
        };
      });

    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        messages: makeHistoryMessages(40, 40),
        totalMessages: 80,
        hasOlderMessages: true,
      }),
    });

    const olderBar = page.locator(".older-messages-bar");
    const olderBtn = olderBar.getByRole("button");
    await expect(olderBtn).toBeVisible();
    await expect(olderBtn).toHaveText("Show earlier messages (40)");

    // Wait for initial rAF scroll-to-bottom to settle
    await expect
      .poll(async () =>
        page.locator(".stream").evaluate((el) => ({
          scrollTop: el.scrollTop,
          distance: el.scrollHeight - el.scrollTop - el.clientHeight,
        }))
      )
      .toEqual(
        expect.objectContaining({
          scrollTop: expect.any(Number),
        })
      );
    const initialScroll = await page.locator(".stream").evaluate((el) => ({
      scrollTop: el.scrollTop,
      distance: el.scrollHeight - el.scrollTop - el.clientHeight,
    }));
    expect(initialScroll.scrollTop).toBeGreaterThan(120);
    expect(initialScroll.distance).toBeLessThanOrEqual(4);

    // Initial mount must NOT auto-fire loadOlderMessages
    const initialPosted = await getPosted<ChatToHostMessage>(page);
    expect(
      initialPosted.filter((m) => m.type === "loadOlderMessages")
    ).toEqual([]);
    await clearPosted(page);

    // Scroll near top (<= 120px) -> auto-triggers loadOlderMessages
    await page.locator(".stream").evaluate((el) => {
      el.scrollTop = 60;
      el.dispatchEvent(new Event("scroll"));
    });

    await expect(olderBtn).toContainText("Loading earlier messages...");
    await expect(olderBtn).toBeDisabled();
    let posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual({
      type: "loadOlderMessages",
      beforeId: "hist-40",
      limit: 40,
    });

    // Anchor check: measure hist-40 position in viewport before prepending
    const anchorBeforeScrollLoad = await page
      .locator(".user-text", { hasText: "History entry #40 — line 1" })
      .evaluate((el) => el.getBoundingClientRect().top);

    await sendHostMessage(page, {
      type: "olderMessages",
      messages: makeHistoryMessages(20, 20),
      hasOlderMessages: true,
      totalMessages: 80,
    });

    await expect(olderBtn).toBeEnabled();
    await expect(olderBtn).toHaveText("Show earlier messages (20)");
    await expect(
      page.locator(".user-text", { hasText: "History entry #20 — line 1" })
    ).toHaveCount(1);

    // Wait a frame and assert scrollTop stayed anchored on hist-40 (neither jumped to top nor bottom)
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => r()))
    );
    const afterFirstLoad = await page.locator(".stream").evaluate((el) => ({
      scrollTop: el.scrollTop,
      distance: el.scrollHeight - el.scrollTop - el.clientHeight,
    }));
    expect(afterFirstLoad.scrollTop).toBeGreaterThan(200);
    expect(afterFirstLoad.distance).toBeGreaterThan(100);
    const anchorAfterScrollLoad = await page
      .locator(".user-text", { hasText: "History entry #40 — line 1" })
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(Math.abs(anchorAfterScrollLoad - anchorBeforeScrollLoad)).toBeLessThanOrEqual(4);

    // Part 2: Click button directly (short non-overflowing session where auto-load does not fire)
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        sessionId: "session-click-older",
        messages: makeHistoryMessages(20, 4),
        totalMessages: 24,
        hasOlderMessages: true,
      }),
    });
    await expect(olderBtn).toBeVisible();
    await expect(olderBtn).toHaveText("Show earlier messages (20)");
    await clearPosted(page);

    await olderBtn.click();
    await expect(olderBtn).toContainText("Loading earlier messages...");
    posted = await getPosted<ChatToHostMessage>(page);
    expect(posted).toContainEqual({
      type: "loadOlderMessages",
      beforeId: "hist-20",
      limit: 40,
    });

    await sendHostMessage(page, {
      type: "olderMessages",
      messages: makeHistoryMessages(0, 20),
      hasOlderMessages: false,
      totalMessages: 24,
    });

    await expect(olderBar).toHaveCount(0);
    await expect(
      page.locator(".user-text", { hasText: "History entry #0 — line 1" })
    ).toHaveCount(1);

    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => r()))
    );
    const afterFinalLoad = await page.locator(".stream").evaluate((el) => ({
      scrollTop: el.scrollTop,
      rectTop: el.getBoundingClientRect().top,
      rectBottom: el.getBoundingClientRect().bottom,
    }));
    expect(afterFinalLoad.scrollTop).toBeGreaterThan(200);
    const anchorAfterClick = await page
      .locator(".user-text", { hasText: "History entry #20 — line 1" })
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(anchorAfterClick).toBeGreaterThanOrEqual(afterFinalLoad.rectTop);
    expect(anchorAfterClick).toBeLessThanOrEqual(afterFinalLoad.rectBottom);

    errors.assertClean();
  });

  test("renders live thinking timer, estimated tokens, and exact single-thought usage on turnDone", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });

    const t0 = await page.evaluate(() => Date.now());
    await sendHostMessage(page, {
      type: "thoughtDelta",
      messageId: "a-think-1",
      delta: "Inspecting workspace",
      timestamp: t0,
    });

    const toggle = page.locator(".thought-toggle");
    const thoughtText = page.locator(".thought-text");
    await expect(thoughtText).toHaveText("Thinking for 0s (~5 tokens)");
    await expect(thoughtText).toHaveAttribute(
      "title",
      "Elapsed thinking time and estimated tokens"
    );

    // Live 1-second timer ticks up while still thinking
    await expect(thoughtText).toHaveText(/^Thinking for [1-3]s \(~5 tokens\)$/);

    // Streaming additional thought text updates estimated token count live
    await sendHostMessage(page, {
      type: "thoughtDelta",
      messageId: "a-think-1",
      delta: " and reviewing all configuration entries carefully right now",
    });
    await expect(thoughtText).toHaveText(/^Thinking for [1-4]s \(~20 tokens\)$/);

    // Text arrival freezes the thought duration while keeping estimate until turnDone
    await sendHostMessage(page, {
      type: "streamDelta",
      messageId: "a-think-1",
      delta: "Here is the answer.",
    });
    await expect(toggle).not.toContainText("Thinking");
    await expect(thoughtText).toHaveText(/^Thought for [1-4]s \(~20 tokens\)$/);
    await expect(page.locator(".turn-usage")).toHaveCount(0);

    // turnDone with exact usage replaces single-thought estimate and renders footer
    await sendHostMessage(page, {
      type: "turnDone",
      messageId: "a-think-1",
      usage: {
        inputTokens: 12500,
        cachedReadTokens: 3200,
        thoughtTokens: 640,
        outputTokens: 1400,
        totalTokens: 14540,
      },
    });

    await expect(thoughtText).toHaveText(/^Thought for [1-4]s \(640 tokens\)$/);
    await expect(thoughtText).not.toContainText("~");
    await expect(thoughtText).not.toContainText("·");
    await expect(thoughtText).toHaveAttribute(
      "title",
      "Thinking duration and exact thinking tokens"
    );

    const usageFooter = page.locator(".turn-usage");
    await expect(usageFooter).toBeVisible();
    await expect(usageFooter).toHaveText("640 thinking tokens, 1.4K output tokens");
    const tooltip = (await usageFooter.getAttribute("title")) ?? "";
    expect(tooltip).not.toContain("·");
    expect(tooltip).toMatch(
      /Input:\s*12[,\s\u00a0]?500 tokens,\s*Cached read:\s*3[,\s\u00a0]?200 tokens,\s*Thinking:\s*640 tokens,\s*Output:\s*1[,\s\u00a0]?400 tokens,\s*Total:\s*14[,\s\u00a0]?540 tokens$/
    );
    await expect(usageFooter).toHaveAttribute("aria-label", tooltip);

    errors.assertClean();
  });

  test("freezes first thought on tool arrival, starts fresh second thought, and keeps per-block estimates on multi-thought turnDone", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });

    const now = await page.evaluate(() => Date.now());
    await sendHostMessage(page, {
      type: "thoughtDelta",
      messageId: "a-multi",
      delta: "Step one reasoning text.",
      timestamp: now - 2500,
    });

    const toggles = page.locator(".thought-toggle");
    const texts = page.locator(".thought-text");
    await expect(toggles).toHaveCount(1);
    await expect(texts.nth(0)).toHaveText(/^Thinking for [23]s \(~6 tokens\)$/);

    // Tool arrival freezes the first thought
    await sendHostMessage(page, {
      type: "toolUpdate",
      messageId: "a-multi",
      tool: { id: "t-1", title: "Read config.ts", status: "completed" },
    });
    await expect(texts.nth(0)).toHaveText(/^Thought for [23]s \(~6 tokens\)$/);
    const firstFrozenText = (await texts.nth(0).textContent()) ?? "";
    expect(firstFrozenText).toMatch(/^Thought for [23]s \(~6 tokens\)$/);

    // Second thought starts a fresh live timer
    const now2 = await page.evaluate(() => Date.now());
    await sendHostMessage(page, {
      type: "thoughtDelta",
      messageId: "a-multi",
      delta: "Step two reasoning after reading the file.",
      timestamp: now2,
    });
    await expect(toggles).toHaveCount(2);
    await expect(texts.nth(0)).toHaveText(firstFrozenText);
    await expect(texts.nth(1)).toHaveText(/^Thinking for 0s \(~11 tokens\)$/);

    // Text freezes second thought; turnDone keeps individual estimates and shows combined exact footer
    await sendHostMessage(page, {
      type: "streamDelta",
      messageId: "a-multi",
      delta: "All done.",
    });
    await sendHostMessage(page, {
      type: "turnDone",
      messageId: "a-multi",
      usage: {
        thoughtTokens: 920,
        outputTokens: 250,
        totalTokens: 1170,
      },
    });

    await expect(texts.nth(0)).toHaveText(firstFrozenText);
    await expect(texts.nth(1)).toHaveText(/^Thought for (<1s|1s) \(~11 tokens\)$/);

    const usageFooter = page.locator(".turn-usage");
    await expect(usageFooter).toBeVisible();
    await expect(usageFooter).toHaveText("920 thinking tokens, 250 output tokens");

    errors.assertClean();
  });

  test("renders historical replayed thought without timer metadata or turn usage footer", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, {
      type: "init",
      state: makeChatState({
        messages: [
          {
            id: "u-hist",
            role: "user",
            text: "Explain this",
            timestamp: Date.now() - 10_000,
          },
          {
            id: "a-hist",
            role: "assistant",
            text: "Here is the explanation.",
            thoughts: "Legacy replayed thought",
            parts: [
              { type: "thought", text: "Legacy replayed thought" },
              { type: "text", text: "Here is the explanation." },
            ],
            timestamp: Date.now() - 9_000,
          },
        ],
      }),
    });

    const toggle = page.locator(".thought-toggle");
    const thoughtText = page.locator(".thought-text");
    await expect(toggle).toHaveCount(1);
    await expect(toggle).toHaveText("Thought");
    await expect(thoughtText).toHaveText("Thought");
    await expect(thoughtText).not.toHaveAttribute("title");
    await expect(page.locator(".turn-usage")).toHaveCount(0);

    errors.assertClean();
  });

  test("freezes live thought on whitespace-only streamDelta even when text block is omitted", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });

    const t0 = await page.evaluate(() => Date.now());
    await sendHostMessage(page, {
      type: "thoughtDelta",
      messageId: "a-ws",
      delta: "Inspecting workspace",
      timestamp: t0,
    });

    const toggle = page.locator(".thought-toggle");
    const thoughtText = page.locator(".thought-text");
    await expect(thoughtText).toContainText("Thinking for ");
    await expect(toggle.locator(".pulse-dot")).toHaveCount(1);

    // Whitespace-only text delta is dropped by markdown rendering, yet must freeze the thought
    await sendHostMessage(page, {
      type: "streamDelta",
      messageId: "a-ws",
      delta: "\n\n",
      timestamp: t0 + 2200,
    });

    await expect(toggle).not.toContainText("Thinking");
    await expect(toggle.locator(".pulse-dot")).toHaveCount(0);
    await expect(thoughtText).toHaveText("Thought for 2s (~5 tokens)");
    await expect(thoughtText).toHaveAttribute(
      "title",
      "Thinking duration and approximate estimated tokens"
    );

    errors.assertClean();
  });

  test("hides turn usage and keeps estimate when turnDone reports zero token counts", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });

    const t0 = await page.evaluate(() => Date.now());
    await sendHostMessage(page, {
      type: "thoughtDelta",
      messageId: "a-zero",
      delta: "Inspecting workspace",
      timestamp: t0,
    });
    await sendHostMessage(page, {
      type: "streamDelta",
      messageId: "a-zero",
      delta: "Short answer.",
      timestamp: t0 + 3000,
    });
    await sendHostMessage(page, {
      type: "turnDone",
      messageId: "a-zero",
      usage: {
        thoughtTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
      },
    });

    const thoughtText = page.locator(".thought-text");
    await expect(thoughtText).toHaveText("Thought for 3s (~5 tokens)");
    await expect(thoughtText).toHaveAttribute(
      "title",
      "Thinking duration and approximate estimated tokens"
    );
    await expect(page.locator(".turn-usage")).toHaveCount(0);

    errors.assertClean();
  });

  test("formats durations >= 60s, K/M counts, and separate cached read/write tooltips", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "chat", "dark");
    await sendHostMessage(page, { type: "init", state: makeChatState() });

    const t0 = await page.evaluate(() => Date.now());
    await sendHostMessage(page, {
      type: "thoughtDelta",
      messageId: "a-long",
      delta: "Deep architectural analysis.",
      timestamp: t0,
    });
    await sendHostMessage(page, {
      type: "streamDelta",
      messageId: "a-long",
      delta: "Final report.",
      timestamp: t0 + 65_000,
    });
    await sendHostMessage(page, {
      type: "turnDone",
      messageId: "a-long",
      usage: {
        inputTokens: 12_000,
        cachedReadTokens: 4_500,
        cachedWriteTokens: 1_800,
        thoughtTokens: 1_200,
        outputTokens: 1_500_000,
        totalTokens: 1_519_500,
      },
    });

    const thoughtText = page.locator(".thought-text");
    await expect(thoughtText).toHaveText("Thought for 1m 05s (1.2K tokens)");
    await expect(thoughtText).toHaveAttribute(
      "title",
      "Thinking duration and exact thinking tokens"
    );

    const usageFooter = page.locator(".turn-usage");
    await expect(usageFooter).toBeVisible();
    await expect(usageFooter).toHaveText("1.2K thinking tokens, 1.5M output tokens");
    const tooltip = (await usageFooter.getAttribute("title")) ?? "";
    expect(tooltip).not.toContain("·");
    expect(tooltip).toMatch(
      /Input:\s*12[,\s\u00a0]?000 tokens,\s*Cached read:\s*4[,\s\u00a0]?500 tokens,\s*Cached write:\s*1[,\s\u00a0]?800 tokens,\s*Thinking:\s*1[,\s\u00a0]?200 tokens,\s*Output:\s*1[,\s\u00a0]?500[,\s\u00a0]?000 tokens,\s*Total:\s*1[,\s\u00a0]?519[,\s\u00a0]?500 tokens$/
    );
    await expect(usageFooter).toHaveAttribute("aria-label", tooltip);

    errors.assertClean();
  });
});
