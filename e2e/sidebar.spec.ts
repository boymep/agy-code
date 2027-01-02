import { expect, test, type Locator } from "@playwright/test";
import type {
  QuotaGroup,
  SidebarSession,
  SidebarToHostMessage,
} from "../src/types";
import {
  attachErrorGuards,
  clearPosted,
  getPosted,
  mountWebview,
  sendHostMessage,
} from "./harness";

function makeSessions(count: number, archivedCount = 2): SidebarSession[] {
  const now = Date.now();
  const active: SidebarSession[] = Array.from({ length: count }, (_, idx) => ({
    sessionId: `s-${idx + 1}`,
    title: `Refactor module ${idx + 1} with long title for overflow check`,
    updatedAt: new Date(now - idx * 3_600_000).toISOString(),
    active: idx === 0,
    running: idx === 1,
    archived: false,
  }));
  const archived: SidebarSession[] = Array.from(
    { length: archivedCount },
    (_, idx) => ({
      sessionId: `arch-${idx + 1}`,
      title: `Archived conversation ${idx + 1}`,
      updatedAt: new Date(now - (idx + 5) * 86_400_000).toISOString(),
      active: false,
      running: false,
      archived: true,
    })
  );
  return [...active, ...archived];
}

function makeQuotaGroups(): QuotaGroup[] {
  const reset = new Date(Date.now() + 3 * 3_600_000).toISOString();
  return [
    {
      name: "Gemini Models",
      buckets: [
        { id: "g-5h", window: "5h", remainingPercent: 85, resetTime: reset },
        { id: "g-wk", window: "weekly", remainingPercent: 35, resetTime: reset },
      ],
    },
    {
      name: "Claude and GPT Models",
      buckets: [
        { id: "c-5h", window: "5h", remainingPercent: 12, resetTime: reset },
        { id: "c-wk", window: "weekly", remainingPercent: 64, resetTime: reset },
      ],
    },
  ];
}

async function expectStatusLeftOfRefresh(
  status: Locator,
  refreshBtn: Locator
): Promise<void> {
  const [statusBox, refreshBox] = await Promise.all([
    status.boundingBox(),
    refreshBtn.boundingBox(),
  ]);
  expect(statusBox).not.toBeNull();
  expect(refreshBox).not.toBeNull();
  expect(statusBox!.x + statusBox!.width).toBeLessThanOrEqual(
    refreshBox!.x + 0.5
  );
  const statusCenterY = statusBox!.y + statusBox!.height / 2;
  const refreshCenterY = refreshBox!.y + refreshBox!.height / 2;
  expect(Math.abs(statusCenterY - refreshCenterY)).toBeLessThan(4);
}

test.describe("Sidebar webview", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 280, height: 600 });
  });

  test("shows initial loading spinner then transitions to empty state", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "sidebar", "dark");

    await expect(
      page.getByRole("status", { name: "Loading sessions" })
    ).toBeVisible();
    await expect(page.getByText("Loading sessions…")).toBeVisible();
    await expect(page.getByText("No sessions yet")).toBeHidden();

    await sendHostMessage(page, {
      type: "sessions",
      sessions: [],
      loading: false,
    });

    await expect(page.getByText("Loading sessions…")).toBeHidden();
    await expect(page.getByText("No sessions yet")).toBeVisible();

    errors.assertClean();
  });

  test("preserves row height on hover and supports session actions", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "sidebar", "dark");
    await sendHostMessage(page, {
      type: "sessions",
      sessions: makeSessions(15, 2),
      loading: false,
    });
    await clearPosted(page);

    const rows = page.locator(".session-list .session-row");
    await expect(rows).toHaveCount(15);

    const row0 = rows.nth(0);
    const row1 = rows.nth(1);
    const before0 = await row0.boundingBox();
    const before1 = await row1.boundingBox();
    expect(before0).not.toBeNull();
    expect(before1).not.toBeNull();

    await row0.hover();
    await expect(row0.locator(".session-actions")).toBeVisible();

    const during0 = await row0.boundingBox();
    const during1 = await row1.boundingBox();
    expect(during0).not.toBeNull();
    expect(during1).not.toBeNull();
    expect(Math.abs(before0!.height - during0!.height)).toBeLessThan(0.5);
    expect(Math.abs(before1!.height - during1!.height)).toBeLessThan(0.5);
    expect(Math.abs(before1!.y - during1!.y)).toBeLessThan(0.5);

    await row0.locator(".session-main").click();
    let posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "openSession", sessionId: "s-1" });

    await clearPosted(page);
    await row0.hover();
    await row0.getByRole("button", { name: "Rename session" }).click();
    const renameInput = page.getByRole("textbox", { name: "Rename session" });
    await expect(renameInput).toBeVisible();
    await renameInput.fill("Renamed session");
    await renameInput.press("Enter");
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({
      type: "renameSession",
      sessionId: "s-1",
      title: "Renamed session",
    });

    await clearPosted(page);
    await row1.hover();
    await row1.getByRole("button", { name: "Rename session" }).click();
    await expect(renameInput).toBeVisible();
    await renameInput.fill("Cancelled rename");
    await renameInput.press("Escape");
    await expect(renameInput).toBeHidden();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted.some((m) => m.type === "renameSession")).toBe(false);

    await clearPosted(page);
    await row0.hover();
    await row0.getByRole("button", { name: "Archive session" }).click();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({
      type: "archiveSession",
      sessionId: "s-1",
    });

    await clearPosted(page);
    await page.getByRole("button", { name: /Archived sessions/ }).click();
    const archivedRows = page.locator(".archived-list .session-row");
    await expect(archivedRows).toHaveCount(2);
    await archivedRows.nth(0).hover();
    await archivedRows
      .nth(0)
      .getByRole("button", { name: "Unarchive session" })
      .click();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({
      type: "unarchiveSession",
      sessionId: "arch-1",
    });

    await clearPosted(page);
    await row0.hover();
    await row0.getByRole("button", { name: "Delete session" }).click();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "deleteSession", sessionId: "s-1" });

    await clearPosted(page);
    await page.getByRole("button", { name: "New session" }).click();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "newSession" });

    errors.assertClean();
  });

  test("renders quota limits loading, populated, refresh, and error states", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "sidebar", "dark");
    await clearPosted(page);

    const quotaHeader = page.locator(".quota-header");
    const refreshBtn = quotaHeader.getByRole("button", {
      name: "Refresh limits",
    });

    await sendHostMessage(page, { type: "quota", groups: [], loading: true });
    const loadingStatus = quotaHeader.getByText("Loading…");
    await expect(loadingStatus).toBeVisible();
    await expect(loadingStatus).toHaveAttribute("role", "status");
    await expectStatusLeftOfRefresh(loadingStatus, refreshBtn);
    await expect(refreshBtn).toBeEnabled();
    await expect(refreshBtn).toHaveAttribute("aria-busy", "true");
    await expect(refreshBtn).toHaveClass(/spinning/);

    await refreshBtn.click();
    let posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "refreshQuota" });

    await clearPosted(page);
    await refreshBtn.click();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toEqual([]);

    await sendHostMessage(page, {
      type: "quota",
      groups: makeQuotaGroups(),
      loading: false,
    });
    await expect(page.getByText("Gemini")).toBeVisible();
    await expect(page.getByText("Claude / GPT")).toBeVisible();
    await expect(page.locator(".quota-window")).toHaveText([
      "5h",
      "7d",
      "5h",
      "7d",
    ]);
    await expect(page.locator(".quota-pct")).toHaveText([
      "85%",
      "35%",
      "12%",
      "64%",
    ]);
    await expect(page.locator(".quota-fill.is-warn")).toHaveCount(1);
    await expect(page.locator(".quota-fill.is-danger")).toHaveCount(1);

    await expect(refreshBtn).toBeEnabled();
    await expect(refreshBtn).toHaveAttribute("aria-busy", "false");
    await clearPosted(page);
    await page.waitForTimeout(450);
    await refreshBtn.click();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "refreshQuota" });

    await sendHostMessage(page, {
      type: "quota",
      groups: [],
      loading: false,
      error: "Quota endpoint unreachable",
    });
    const unavailable = quotaHeader.getByText("Unavailable");
    await expect(unavailable).toBeVisible();
    await expect(unavailable).toHaveAttribute("role", "alert");
    await expect(unavailable).toHaveAttribute(
      "title",
      "Quota endpoint unreachable"
    );
    await expectStatusLeftOfRefresh(unavailable, refreshBtn);

    errors.assertClean();
  });

  test("shows app-styled reset tooltip on quota bucket hover within viewport", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "sidebar", "dark");

    const now = Date.now();
    const groups: QuotaGroup[] = [
      {
        name: "Gemini Models",
        buckets: [
          {
            id: "g-5h",
            window: "5h",
            remainingPercent: 85,
            resetTime: new Date(now + (2 * 60 + 15) * 60_000).toISOString(),
          },
          {
            id: "g-wk",
            window: "weekly",
            remainingPercent: 35,
            resetTime: new Date(now + 26 * 3_600_000).toISOString(),
          },
        ],
      },
      {
        name: "Claude and GPT Models",
        buckets: [
          {
            id: "c-5h",
            window: "5h",
            remainingPercent: 12,
            resetTime: new Date(now + 20_000).toISOString(),
          },
          {
            id: "c-wk",
            window: "weekly",
            remainingPercent: 64,
          },
        ],
      },
    ];

    await sendHostMessage(page, {
      type: "sessions",
      sessions: makeSessions(20, 0),
      loading: false,
    });
    await sendHostMessage(page, {
      type: "quota",
      groups,
      loading: false,
    });

    const buckets = page.locator(".quota-bucket");
    await expect(buckets).toHaveCount(4);
    for (let i = 0; i < 4; i++) {
      await expect(buckets.nth(i)).not.toHaveAttribute("title");
    }

    const tooltip = page.locator(".quota-tooltip");
    await expect(tooltip).toHaveCount(0);

    await buckets.nth(0).hover();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("Resets in 2h 15m");
    await expect(tooltip).toHaveAttribute("id", "quota-tooltip");
    const leftBucketBox = await buckets.nth(0).boundingBox();
    const leftBox = await tooltip.boundingBox();
    expect(leftBucketBox).not.toBeNull();
    expect(leftBox).not.toBeNull();
    expect(leftBox!.x).toBeGreaterThanOrEqual(0);
    expect(leftBox!.x + leftBox!.width).toBeLessThanOrEqual(280);
    expect(leftBox!.y).toBeGreaterThanOrEqual(
      leftBucketBox!.y + leftBucketBox!.height
    );
    expect(leftBox!.y + leftBox!.height).toBeLessThanOrEqual(600);

    await buckets.nth(1).hover();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("Resets in 1d 2h");
    const rightBucketBox = await buckets.nth(1).boundingBox();
    const rightBox = await tooltip.boundingBox();
    expect(rightBucketBox).not.toBeNull();
    expect(rightBox).not.toBeNull();
    expect(rightBox!.x).toBeGreaterThanOrEqual(0);
    expect(rightBox!.x + rightBox!.width).toBeLessThanOrEqual(280);
    expect(rightBox!.y).toBeGreaterThanOrEqual(
      rightBucketBox!.y + rightBucketBox!.height
    );
    expect(rightBox!.y + rightBox!.height).toBeLessThanOrEqual(600);

    await buckets.nth(2).hover();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("Resets soon");

    await page.getByRole("button", { name: "New session" }).hover();
    await expect(tooltip).toHaveCount(0);

    await buckets.nth(3).hover();
    await expect(tooltip).toHaveCount(0);

    await buckets.nth(0).focus();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("Resets in 2h 15m");
    await expect(buckets.nth(0)).toHaveAttribute(
      "aria-describedby",
      "quota-tooltip"
    );
    await expect(buckets.nth(1)).not.toHaveAttribute("aria-describedby");

    await buckets.nth(0).blur();
    await expect(tooltip).toHaveCount(0);
    await expect(buckets.nth(0)).not.toHaveAttribute("aria-describedby");

    await buckets.nth(0).hover();
    await expect(tooltip).toBeVisible();
    await sendHostMessage(page, {
      type: "quota",
      groups,
      loading: false,
    });
    await expect(tooltip).toHaveCount(0);

    await buckets.nth(1).hover();
    await expect(tooltip).toBeVisible();
    await page.locator(".session-list").evaluate((el) => {
      el.scrollTop = 40;
      el.dispatchEvent(new Event("scroll"));
    });
    await expect(tooltip).toHaveCount(0);

    await buckets.nth(0).hover();
    await expect(tooltip).toBeVisible();
    await sendHostMessage(page, {
      type: "status",
      status: "starting",
      message: "Reconnecting...",
    });
    await expect(tooltip).toHaveCount(0);

    errors.assertClean();
  });

  test("shows error status banner and triggers restartServer", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "sidebar", "dark");
    await clearPosted(page);

    await sendHostMessage(page, {
      type: "status",
      status: "error",
      message: "ACP server crashed",
    });
    const alert = page.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("ACP server crashed");

    await page.getByRole("button", { name: "Restart" }).click();
    const posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "restartServer" });

    await sendHostMessage(page, { type: "status", status: "ready" });
    await expect(alert).toBeHidden();

    errors.assertClean();
  });

  test("renders compact sign-in card and dispatches auth actions", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "sidebar", "dark");
    await sendHostMessage(page, {
      type: "sessions",
      sessions: makeSessions(2, 0),
      loading: false,
    });
    await clearPosted(page);

    await sendHostMessage(page, {
      type: "authState",
      auth: { status: "required" },
    });
    const card = page.locator(".auth-sidebar-card");
    await expect(card).toBeVisible();
    await expect(card.getByText("Sign in required")).toBeVisible();

    await card.getByRole("button", { name: "Sign in in browser" }).click();
    let posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "startLogin", mode: "browser" });

    await clearPosted(page);
    await card.getByRole("button", { name: "Open form" }).click();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "openLogin" });

    await clearPosted(page);
    await sendHostMessage(page, {
      type: "authState",
      auth: { status: "waiting", mode: "browser" },
    });
    await expect(
      card.getByText("Waiting for browser sign-in...")
    ).toBeVisible();
    await card.getByRole("button", { name: "Cancel" }).click();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "cancelLogin" });

    await sendHostMessage(page, {
      type: "authState",
      auth: { status: "idle" },
    });
    await expect(card).toHaveCount(0);

    errors.assertClean();
  });

  test("supports pinning and unpinning sessions without layout shift or overflow", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "sidebar", "dark");

    const now = Date.now();
    const sessions: SidebarSession[] = [
      {
        sessionId: "pin-1",
        title:
          "Pinned architecture review session with a very long title that must truncate cleanly at 280px",
        updatedAt: new Date(now - 60_000).toISOString(),
        active: true,
        running: false,
        archived: false,
        pinned: true,
      },
      {
        sessionId: "unpin-1",
        title: "Regular follow-up task",
        updatedAt: new Date(now - 3_600_000).toISOString(),
        active: false,
        running: false,
        archived: false,
        pinned: false,
      },
      {
        sessionId: "arch-1",
        title: "Archived conversation",
        updatedAt: new Date(now - 5 * 86_400_000).toISOString(),
        active: false,
        running: false,
        archived: true,
        pinned: false,
      },
    ];

    await sendHostMessage(page, {
      type: "sessions",
      sessions,
      loading: false,
    });
    await clearPosted(page);

    await expect(page.locator(".session-section-label")).toHaveText("Pinned");
    await expect(page.locator(".session-section-divider")).toHaveCount(1);

    const rows = page.locator(".session-list .session-row");
    await expect(rows).toHaveCount(2);

    const pinnedRow = rows.nth(0);
    const unpinnedRow = rows.nth(1);
    await expect(pinnedRow).toHaveClass(/is-pinned/);
    await expect(pinnedRow.locator(".pin-indicator")).toBeVisible();
    await expect(pinnedRow.locator(".pin-indicator")).toHaveAttribute(
      "aria-hidden",
      "true"
    );
    await expect(unpinnedRow.locator(".pin-indicator")).toHaveCount(0);

    const beforePinned = await pinnedRow.boundingBox();
    expect(beforePinned).not.toBeNull();
    expect(Math.abs(beforePinned!.height - 28)).toBeLessThan(0.5);

    await pinnedRow.hover();
    await expect(pinnedRow.locator(".pin-indicator")).toBeHidden();
    await expect(pinnedRow.locator(".session-actions")).toBeVisible();

    const duringPinned = await pinnedRow.boundingBox();
    expect(duringPinned).not.toBeNull();
    expect(Math.abs(beforePinned!.height - duringPinned!.height)).toBeLessThan(
      0.5
    );

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth + 1);

    const unpinBtn = pinnedRow.getByRole("button", { name: "Unpin session" });
    await expect(unpinBtn).toHaveAttribute("aria-pressed", "true");
    await unpinBtn.click();
    let posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({
      type: "unpinSession",
      sessionId: "pin-1",
    });

    await clearPosted(page);
    await unpinnedRow.hover();
    const pinBtn = unpinnedRow.getByRole("button", { name: "Pin session" });
    await expect(pinBtn).toHaveAttribute("aria-pressed", "false");
    await pinBtn.click();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({
      type: "pinSession",
      sessionId: "unpin-1",
    });

    await page.getByRole("button", { name: /Archived sessions/ }).click();
    const archivedRow = page.locator(".archived-list .session-row").nth(0);
    await expect(archivedRow).toBeVisible();
    await expect(archivedRow.locator(".pin-indicator")).toHaveCount(0);
    await archivedRow.hover();
    await expect(
      archivedRow.getByRole("button", { name: /Pin session|Unpin session/ })
    ).toHaveCount(0);

    await sendHostMessage(page, {
      type: "sessions",
      sessions: sessions.map((s) => ({ ...s, pinned: false })),
      loading: false,
    });
    await expect(page.locator(".session-section-label")).toHaveCount(0);
    await expect(page.locator(".session-section-divider")).toHaveCount(0);

    errors.assertClean();
  });

  test("refreshes quota from error state and shows error note when cached refresh fails", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await mountWebview(page, "sidebar", "dark");
    await clearPosted(page);

    const quotaHeader = page.locator(".quota-header");
    const refreshBtn = quotaHeader.getByRole("button", {
      name: "Refresh limits",
    });

    await sendHostMessage(page, {
      type: "quota",
      groups: [],
      loading: false,
      error: "CLI error",
    });
    const unavailable = quotaHeader.getByText("Unavailable");
    await expect(unavailable).toBeVisible();
    await expect(unavailable).toHaveAttribute("role", "alert");
    await expect(unavailable).toHaveAttribute("title", "CLI error");
    await expectStatusLeftOfRefresh(unavailable, refreshBtn);

    await expect(refreshBtn).toBeEnabled();
    await refreshBtn.click();

    let posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "refreshQuota" });
    const loadingStatus = quotaHeader.getByText("Loading…");
    await expect(loadingStatus).toBeVisible();
    await expect(loadingStatus).toHaveAttribute("role", "status");
    await expectStatusLeftOfRefresh(loadingStatus, refreshBtn);
    await expect(unavailable).toBeHidden();
    await expect(refreshBtn).toBeEnabled();
    await expect(refreshBtn).toHaveAttribute("aria-busy", "true");
    await expect(refreshBtn).toHaveClass(/spinning/);

    await clearPosted(page);
    await page.waitForTimeout(450);
    await refreshBtn.click();
    posted = await getPosted<SidebarToHostMessage>(page);
    expect(posted).toContainEqual({ type: "refreshQuota" });

    await sendHostMessage(page, {
      type: "quota",
      groups: makeQuotaGroups(),
      loading: false,
    });
    await expect(loadingStatus).toBeHidden();
    await expect(unavailable).toBeHidden();
    await expect(page.getByText("Gemini")).toBeVisible();
    await expect(page.getByText("Claude / GPT")).toBeVisible();
    await expect(refreshBtn).toBeEnabled();
    await expect(refreshBtn).toHaveAttribute("aria-busy", "false");

    await sendHostMessage(page, {
      type: "quota",
      groups: makeQuotaGroups(),
      loading: false,
      error: "Quota request timed out",
    });
    await expect(page.getByText("Gemini")).toBeVisible();
    const errorNote = quotaHeader.getByText("Refresh failed");
    await expect(errorNote).toBeVisible();
    await expect(errorNote).toHaveAttribute("role", "alert");
    await expect(errorNote).toHaveAttribute("title", "Quota request timed out");
    await expectStatusLeftOfRefresh(errorNote, refreshBtn);

    errors.assertClean();
  });
});
