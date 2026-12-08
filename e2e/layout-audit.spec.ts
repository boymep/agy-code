import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { ChatState, QuotaGroup, SidebarSession } from "../src/types";
import {
  attachErrorGuards,
  mountWebview,
  sendHostMessage,
  type Theme,
} from "./harness";

const SCREEN_DIR =
  process.env.SCREEN_DIR ||
  path.join(process.cwd(), ".scratch", "screenshots", "audit");

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

function makeEmptyChat(): ChatState {
  return {
    sessionId: "s-empty",
    title: "",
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
        options: [{ value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }],
      },
      {
        id: "thought_level",
        name: "Thinking Level",
        category: "thought_level",
        currentValue: "medium",
        options: [{ value: "medium", name: "Medium" }],
      },
    ],
    modes: [
      { id: "auto", name: "Auto" },
      { id: "plan", name: "Plan" },
    ],
    currentModeId: "auto",
    commands: [{ name: "plan", description: "Create plan" }],
  };
}

function makeRichChat(): ChatState {
  const now = Date.now();
  return {
    ...makeEmptyChat(),
    sessionId: "s-rich",
    title: "Visual audit conversation",
    usage: { used: 18_400, size: 128_000, costAmount: 0.0234, costCurrency: "USD" },
    selection: {
      filePath: "/Users/alice/project/src/index.ts",
      fileName: "index.ts",
      startLine: 14,
      endLine: 28,
      lineCount: 15,
      text: "export const ready = true;",
      languageId: "typescript",
    },
    pendingPermission: {
      requestId: "perm-audit",
      sessionId: "s-rich",
      title: "Run Playwright visual audit",
      detail: "npx playwright test e2e/layout-audit.spec.ts",
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    },
    messages: [
      {
        id: "u-1",
        role: "user",
        text: "Review the attached screenshot and audit responsive widths for [EMAIL_1].",
        attachments: [
          {
            id: "att-img",
            name: "preview.png",
            mimeType: "image/png",
            kind: "image",
            content: TINY_PNG_B64,
            size: 68,
          },
          {
            id: "att-file",
            name: "theme.css",
            mimeType: "text/css",
            kind: "file",
            size: 8420,
          },
        ],
        masked: ["EMAIL", "SECRET"],
        timestamp: now - 5_000,
      },
      {
        id: "a-1",
        role: "assistant",
        thoughts: "Checking stream width, composer alignment, and sidebar row height stability.",
        tools: [
          {
            id: "tool-1",
            title: "File /Users/alice/.gemini/config/GEMINI.md",
            status: "completed",
            input: '{"path":"/Users/alice/.gemini/config/GEMINI.md"}',
            output: "Loaded rules successfully",
            locations: [{ path: "/Users/alice/.gemini/config/GEMINI.md", line: 10 }],
            diff: {
              path: "/Users/alice/.gemini/config/GEMINI.md",
              oldText: "width: 70%;",
              newText: "width: 80%;",
            },
          },
        ],
        text: [
          "### Layout summary",
          "",
          "Widths stay centered with zero horizontal overflow across breakpoints.",
          "",
          "```ts",
          "export const chatWidth = 'clamp(min(100%, 540px), 80%, 1080px)';",
          "```",
          "",
          "| Viewport | Stream | Composer |",
          "| --- | --- | --- |",
          "| 1280px | 80% | 90% |",
          "| 360px | 100% | 100% |",
        ].join("\n"),
        timestamp: now - 2_000,
      },
    ],
  };
}

function makeSidebarSessions(): SidebarSession[] {
  const now = Date.now();
  return [
    ...Array.from({ length: 12 }, (_, idx) => ({
      sessionId: `s-${idx + 1}`,
      title: `Session ${idx + 1} · Audit responsive layout and theme contrast`,
      updatedAt: new Date(now - idx * 3_600_000).toISOString(),
      active: idx === 0,
      running: idx === 1,
      archived: false,
    })),
    {
      sessionId: "arch-1",
      title: "Archived migration notes",
      updatedAt: new Date(now - 5 * 86_400_000).toISOString(),
      active: false,
      running: false,
      archived: true,
    },
  ];
}

function makeQuota(): QuotaGroup[] {
  const reset = new Date(Date.now() + 2 * 3_600_000).toISOString();
  return [
    {
      name: "Gemini Models",
      buckets: [
        { id: "g-5h", window: "5h", remainingPercent: 82, resetTime: reset },
        { id: "g-7d", window: "weekly", remainingPercent: 34, resetTime: reset },
      ],
    },
    {
      name: "Claude and GPT Models",
      buckets: [
        { id: "c-5h", window: "5h", remainingPercent: 14, resetTime: reset },
        { id: "c-7d", window: "weekly", remainingPercent: 68, resetTime: reset },
      ],
    },
  ];
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => ({
    docScroll: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(overflow.docScroll).toBeLessThanOrEqual(overflow.innerWidth + 1);
}

async function capture(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SCREEN_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREEN_DIR, name) });
}

test.describe("Layout and theme visual audit", () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREEN_DIR, { recursive: true });
  });

  const chatMatrix: Array<{ theme: Theme; width: number; height: number; shot?: string }> = [
    { theme: "dark", width: 360, height: 760, shot: "chat-dark-360.png" },
    { theme: "dark", width: 768, height: 800 },
    { theme: "dark", width: 1280, height: 840, shot: "chat-dark-1280.png" },
    { theme: "dark", width: 1440, height: 900 },
    { theme: "light", width: 360, height: 760 },
    { theme: "light", width: 1280, height: 840, shot: "chat-light-1280.png" },
  ];

  for (const cfg of chatMatrix) {
    test(`chat empty and rich layout ${cfg.theme} ${cfg.width}px`, async ({ page }) => {
      const errors = attachErrorGuards(page);
      await page.setViewportSize({ width: cfg.width, height: cfg.height });
      await mountWebview(page, "chat", cfg.theme);

      await sendHostMessage(page, { type: "init", state: makeEmptyChat() });
      await expect(
        page.getByRole("heading", { name: "Agy Code" })
      ).toBeVisible();
      await assertNoHorizontalOverflow(page);
      if (cfg.theme === "dark" && cfg.width === 1280) {
        await capture(page, "chat-empty-dark-1280.png");
      }

      await sendHostMessage(page, { type: "init", state: makeRichChat() });
      await expect(page.locator(".perm-card")).toBeVisible();
      await assertNoHorizontalOverflow(page);

      if (cfg.width === 1280) {
        const streamBox = await page.locator(".stream-inner").boundingBox();
        const composerBox = await page.locator(".composer-wrap").boundingBox();
        expect(streamBox).not.toBeNull();
        expect(composerBox).not.toBeNull();

        const streamRatio = streamBox!.width / cfg.width;
        const composerRatio = composerBox!.width / cfg.width;
        expect(streamRatio).toBeGreaterThanOrEqual(0.75);
        expect(streamRatio).toBeLessThanOrEqual(0.85);
        expect(
          Math.abs(streamBox!.x + streamBox!.width / 2 - cfg.width / 2)
        ).toBeLessThanOrEqual(2);

        expect(composerRatio).toBeGreaterThanOrEqual(0.86);
        expect(composerRatio).toBeLessThanOrEqual(0.94);
        expect(
          Math.abs(composerBox!.x + composerBox!.width / 2 - cfg.width / 2)
        ).toBeLessThanOrEqual(2);
      }

      if (cfg.shot) {
        await capture(page, cfg.shot);
      }

      errors.assertClean();
    });
  }

  for (const theme of ["dark", "light"] as const) {
    test(`sidebar loading, populated, and hover ${theme} 280px`, async ({
      page,
    }) => {
      const errors = attachErrorGuards(page);
      await page.setViewportSize({ width: 280, height: 640 });
      await mountWebview(page, "sidebar", theme);

      await sendHostMessage(page, { type: "quota", groups: [], loading: true });
      await expect(page.getByText("Loading sessions…")).toBeVisible();
      await assertNoHorizontalOverflow(page);
      if (theme === "dark") {
        await capture(page, "sidebar-loading-dark-280.png");
      }

      await sendHostMessage(page, {
        type: "quota",
        groups: makeQuota(),
        loading: false,
      });
      await sendHostMessage(page, {
        type: "sessions",
        sessions: makeSidebarSessions(),
        loading: false,
      });
      const firstRow = page.locator(".session-list .session-row").nth(0);
      await expect(firstRow).toBeVisible();
      await assertNoHorizontalOverflow(page);
      await firstRow.hover();
      await expect(firstRow.locator(".session-actions")).toBeVisible();
      await assertNoHorizontalOverflow(page);
      await capture(page, `sidebar-${theme}-280.png`);

      errors.assertClean();
    });
  }
});
