<script lang="ts">
  import type {
    AuthUiState,
    HostToSidebarMessage,
    QuotaBucket,
    QuotaGroup,
    ServerStatus,
    SidebarSession,
    SidebarToHostMessage,
  } from "../../../src/types";
  import { getVsCodeApi } from "../vscode";

  const vscode = getVsCodeApi<SidebarToHostMessage, unknown>();

  let sessions = $state<SidebarSession[]>([]);
  let sessionsLoading = $state(true);
  let quotaGroups = $state<QuotaGroup[]>([]);
  let quotaLoading = $state(false);
  let quotaError = $state<string | undefined>(undefined);
  let serverStatus = $state<ServerStatus>("idle");
  let statusMessage = $state<string | undefined>(undefined);
  let errorMessage = $state<string | null>(null);
  let authState = $state<AuthUiState>({ status: "idle" });
  let archivedOpen = $state(false);
  let renamingSessionId = $state<string | null>(null);
  let renameSessionDraft = $state("");

  interface QuotaTooltip {
    key: string;
    text: string;
    anchor: DOMRect;
  }

  const TOOLTIP_GAP = 6;
  const TOOLTIP_MARGIN = 8;

  let tooltip = $state<QuotaTooltip | null>(null);
  let tooltipEl = $state<HTMLDivElement | null>(null);
  let tooltipPos = $state<{ left: number; top: number } | null>(null);

  function focusInput(node: HTMLInputElement): void {
    queueMicrotask(() => {
      node.focus();
      node.select();
    });
  }

  function handleHostMessage(event: MessageEvent<HostToSidebarMessage>): void {
    const msg = event.data;
    if (!msg || typeof msg !== "object" || !("type" in msg)) {
      return;
    }
    switch (msg.type) {
      case "sessions":
        sessions = msg.sessions;
        sessionsLoading = Boolean(msg.loading);
        break;
      case "quota":
        if (msg.groups.length > 0 || !msg.loading) {
          quotaGroups = msg.groups;
          hideTooltip();
        }
        quotaLoading = Boolean(msg.loading);
        quotaError = msg.error;
        break;
      case "status":
        serverStatus = msg.status;
        statusMessage = msg.message;
        if (msg.status === "ready") {
          errorMessage = null;
        }
        hideTooltip();
        break;
      case "error":
        errorMessage = msg.message;
        sessionsLoading = false;
        hideTooltip();
        break;
      case "authState":
        authState = msg.auth;
        break;
    }
  }

  $effect(() => {
    window.addEventListener("message", handleHostMessage);
    vscode.postMessage({ type: "ready" });
    return () => window.removeEventListener("message", handleHostMessage);
  });

  $effect(() => {
    if (!tooltip || !tooltipEl) {
      tooltipPos = null;
      return;
    }
    const { anchor } = tooltip;
    const width = tooltipEl.offsetWidth;
    const height = tooltipEl.offsetHeight;
    const maxLeft = Math.max(
      TOOLTIP_MARGIN,
      window.innerWidth - width - TOOLTIP_MARGIN
    );
    const centeredLeft = anchor.left + anchor.width / 2 - width / 2;
    const left = Math.min(maxLeft, Math.max(TOOLTIP_MARGIN, centeredLeft));

    let top = anchor.bottom + TOOLTIP_GAP;
    if (top + height > window.innerHeight - TOOLTIP_MARGIN) {
      top = Math.max(TOOLTIP_MARGIN, anchor.top - height - TOOLTIP_GAP);
    }

    tooltipPos = { left, top };
  });

  $effect(() => {
    if (!tooltip) {
      return;
    }
    window.addEventListener("scroll", hideTooltip, {
      capture: true,
      passive: true,
    });
    window.addEventListener("blur", hideTooltip);
    window.addEventListener("resize", hideTooltip);
    return () => {
      window.removeEventListener("scroll", hideTooltip, { capture: true });
      window.removeEventListener("blur", hideTooltip);
      window.removeEventListener("resize", hideTooltip);
    };
  });

  const activeSessions = $derived(sessions.filter((s) => !s.archived));
  const pinnedSessions = $derived(activeSessions.filter((s) => Boolean(s.pinned)));
  const unpinnedSessions = $derived(activeSessions.filter((s) => !s.pinned));
  const archivedSessions = $derived(sessions.filter((s) => s.archived));

  function relativeTime(iso: string): string {
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) {
      return "";
    }
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) {
      return "now";
    }
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) {
      return `${diffMin}m`;
    }
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) {
      return `${diffHour}h`;
    }
    const diffDay = Math.floor(diffHour / 24);
    if (diffDay === 1) {
      return "Yesterday";
    }
    if (diffDay < 7) {
      return `${diffDay}d`;
    }
    const date = new Date(ms);
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  const QUOTA_REFRESH_COOLDOWN_MS = 400;
  let lastQuotaClickAt = 0;

  function refreshQuota(): void {
    const now = Date.now();
    if (now - lastQuotaClickAt < QUOTA_REFRESH_COOLDOWN_MS) {
      return;
    }
    lastQuotaClickAt = now;
    quotaLoading = true;
    quotaError = undefined;
    vscode.postMessage({ type: "refreshQuota" });
  }

  function clampPercent(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return Math.max(0, Math.min(100, Math.round(value)));
  }

  function shortGroupName(name: string): string {
    const normalized = name.trim().toLowerCase();
    if (normalized === "gemini models") {
      return "Gemini";
    }
    if (normalized === "claude and gpt models") {
      return "Claude / GPT";
    }
    return name;
  }

  function shortWindow(windowName: string): string {
    if (windowName === "5h") {
      return "5h";
    }
    if (windowName === "weekly") {
      return "7d";
    }
    return windowName;
  }

  function formatResetIn(iso?: string): string | null {
    if (!iso) {
      return null;
    }
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) {
      return null;
    }
    const diffMs = ms - Date.now();
    if (diffMs < 60_000) {
      return "Resets soon";
    }
    const totalMinutes = Math.ceil(diffMs / 60_000);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    const parts: string[] = [];
    if (days > 0) {
      parts.push(`${days}d`);
    }
    if (hours > 0) {
      parts.push(`${hours}h`);
    }
    if (days === 0 && minutes > 0) {
      parts.push(`${minutes}m`);
    }
    return `Resets in ${parts.join(" ")}`;
  }

  function showTooltip(
    event: MouseEvent | FocusEvent,
    key: string,
    bucket: QuotaBucket
  ): void {
    const text = formatResetIn(bucket.resetTime);
    if (!text) {
      hideTooltip();
      return;
    }
    const target = event.currentTarget as HTMLElement;
    tooltip = { key, text, anchor: target.getBoundingClientRect() };
  }

  function hideTooltip(): void {
    tooltip = null;
    tooltipPos = null;
  }

  function isRawRpcAuthMessage(message?: string): boolean {
    if (!message) {
      return true;
    }
    const trimmed = message.trim();
    if (!trimmed) {
      return true;
    }
    return /-32000\b/i.test(trimmed) || /authentication required/i.test(trimmed);
  }

  function startRenameSession(session: SidebarSession): void {
    renamingSessionId = session.sessionId;
    renameSessionDraft = session.title;
  }

  function commitRenameSession(): void {
    const id = renamingSessionId;
    const title = renameSessionDraft.trim();
    renamingSessionId = null;
    renameSessionDraft = "";
    if (id && title) {
      vscode.postMessage({ type: "renameSession", sessionId: id, title });
    }
  }
</script>

{#snippet sessionRow(session: SidebarSession, isArchived: boolean)}
  {@const isActive = !isArchived && session.active}
  {@const isPinned = !isArchived && Boolean(session.pinned)}
  {@const isRenaming = renamingSessionId === session.sessionId}
  {@const tabStatus = session.tabStatus ?? (session.running ? "running" : undefined)}
  <div
    class="session-row"
    class:is-active={isActive}
    class:is-archived={isArchived}
    class:is-pinned={isPinned}
  >
    {#if isRenaming}
      <input
        class="inline-input"
        use:focusInput
        bind:value={renameSessionDraft}
        aria-label="Rename session"
        onkeydown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitRenameSession();
          } else if (e.key === "Escape") {
            renamingSessionId = null;
          }
        }}
        onblur={commitRenameSession}
      />
    {:else}
      <button
        type="button"
        class="session-main"
        title={session.title}
        onclick={() =>
          vscode.postMessage({
            type: "openSession",
            sessionId: session.sessionId,
          })}
      >
        {#if tabStatus === "running"}
          <span class="pulse-dot" aria-label="Running" title="Running"></span>
        {:else if tabStatus === "unread"}
          <span
            class="status-dot is-unread"
            aria-label="Needs attention"
            title="Ready / needs attention"
          ></span>
        {:else if tabStatus === "idle"}
          <span class="status-dot is-idle" aria-label="Open" title="Open tab"></span>
        {/if}
        <span class="session-title">{session.title || "Untitled session"}</span>
      </button>

      {#if isPinned}
        <span class="pin-indicator" aria-hidden="true" title="Pinned">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
            <path
              d="M9.8 2.4 13.6 6.2l-.9.9-1-.6-2.3 2.3.6 1.4-1 1-4.2-4.2 1-1 1.4.6 2.3-2.3-.6-1 .9-.9Z"
              fill="currentColor"
            />
            <path
              d="M6.9 9.1 2.5 13.5"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
            />
          </svg>
        </span>
      {/if}

      <span class="session-time">{relativeTime(session.updatedAt)}</span>

      <div class="session-actions">
        {#if !isArchived}
          <button
            type="button"
            class="row-icon"
            class:is-pinned={Boolean(session.pinned)}
            title={session.pinned ? "Unpin" : "Pin"}
            aria-label={session.pinned ? "Unpin session" : "Pin session"}
            aria-pressed={Boolean(session.pinned)}
            onclick={() =>
              vscode.postMessage({
                type: session.pinned ? "unpinSession" : "pinSession",
                sessionId: session.sessionId,
              })}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M9.8 2.4 13.6 6.2l-.9.9-1-.6-2.3 2.3.6 1.4-1 1-4.2-4.2 1-1 1.4.6 2.3-2.3-.6-1 .9-.9Z"
                fill={session.pinned ? "currentColor" : "none"}
                stroke={session.pinned ? "none" : "currentColor"}
                stroke-width={session.pinned ? undefined : "1.3"}
                stroke-linejoin="round"
              />
              <path
                d="M6.9 9.1 2.5 13.5"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linecap="round"
              />
            </svg>
          </button>

          <button
            type="button"
            class="row-icon"
            title="Rename"
            aria-label="Rename session"
            onclick={() => startRenameSession(session)}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <path
                d="M11.2 2.8 13.2 4.8 5.5 12.5 3 13l.5-2.5 7.7-7.7Z"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linejoin="round"
              />
            </svg>
          </button>

          <button
            type="button"
            class="row-icon"
            title="Archive"
            aria-label="Archive session"
            onclick={() =>
              vscode.postMessage({
                type: "archiveSession",
                sessionId: session.sessionId,
              })}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <rect
                x="2.2"
                y="3"
                width="11.6"
                height="2.6"
                rx="0.8"
                stroke="currentColor"
                stroke-width="1.3"
              />
              <path
                d="M3.2 5.6v6.4a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V5.6M6.5 8.5h3"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linecap="round"
              />
            </svg>
          </button>
        {:else}
          <button
            type="button"
            class="row-icon"
            title="Unarchive"
            aria-label="Unarchive session"
            onclick={() =>
              vscode.postMessage({
                type: "unarchiveSession",
                sessionId: session.sessionId,
              })}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <path
                d="M4.5 6.5 8 3l3.5 3.5M8 3v7.5M3 12.5h10"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        {/if}

        <button
          type="button"
          class="row-icon row-icon-danger"
          title="Delete"
          aria-label="Delete session"
          onclick={() =>
            vscode.postMessage({
              type: "deleteSession",
              sessionId: session.sessionId,
            })}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
            <path
              d="M3.5 4.5h9M6 4.5V3.2a.7.7 0 0 1 .7-.7h2.6a.7.7 0 0 1 .7.7v1.3M4.8 4.5l.6 8a1 1 0 0 0 1 .9h3.2a1 1 0 0 0 1-.9l.6-8"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </div>
    {/if}
  </div>
{/snippet}

{#snippet quotaBucketBody(bucket: QuotaBucket, pct: number)}
  <div class="quota-bucket-meta">
    <span class="quota-window">{shortWindow(bucket.window)}</span>
    <span class="quota-pct">{pct}%</span>
  </div>
  <div class="quota-bar">
    <div
      class="quota-fill"
      class:is-warn={pct > 15 && pct <= 40}
      class:is-danger={pct <= 15}
      style:width={`${pct}%`}
    ></div>
  </div>
{/snippet}

<div class="sidebar-shell">
  {#if serverStatus === "error" || errorMessage}
    <div class="status-banner status-error" role="alert">
      <span class="status-text">
        {errorMessage || statusMessage || "ACP server connection error"}
      </span>
      <button
        type="button"
        class="btn status-btn"
        onclick={() => vscode.postMessage({ type: "restartServer" })}
      >
        Restart
      </button>
    </div>
  {:else if serverStatus === "starting"}
    <div class="status-banner status-starting">
      <span class="pulse-dot"></span>
      <span class="status-text">{statusMessage || "Connecting to Agy Code..."}</span>
    </div>
  {/if}

  <div class="top-controls">
    <button
      type="button"
      class="new-session-btn"
      onclick={() => vscode.postMessage({ type: "newSession" })}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
        <path
          d="M8 3.2v9.6M3.2 8h9.6"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
        />
      </svg>
      <span>New session</span>
    </button>
  </div>

  <section class="quota-panel" aria-label="Usage limits">
    <div class="quota-header">
      <span class="quota-heading">Limits</span>
      <div class="quota-header-right">
        {#if !quotaLoading && quotaError}
          <span class="quota-status is-error" role="alert" title={quotaError}>
            {quotaGroups.length > 0 ? "Refresh failed" : "Unavailable"}
          </span>
        {:else if quotaLoading && quotaGroups.length === 0}
          <span class="quota-status" role="status">Loading…</span>
        {/if}
        <button
          type="button"
          class="quota-refresh"
          class:spinning={quotaLoading}
          title="Refresh limits"
          aria-label="Refresh limits"
          aria-busy={quotaLoading}
          onclick={refreshQuota}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
            <path
              d="M12.8 8a4.8 4.8 0 1 1-1.4-3.4l1.4 1.4M12.8 2.8V6H9.6"
              stroke="currentColor"
              stroke-width="1.35"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </div>
    </div>

    {#if quotaGroups.length > 0}
      <div class="quota-groups">
        {#each quotaGroups as group (group.name)}
          <div class="quota-group">
            <span class="quota-group-name" title={group.name}>
              {shortGroupName(group.name)}
            </span>
            <div class="quota-buckets">
              {#each group.buckets as bucket (bucket.id)}
                {@const pct = clampPercent(bucket.remainingPercent)}
                {@const hasReset = formatResetIn(bucket.resetTime) !== null}
                {@const tipKey = `${group.name}:${bucket.id}`}
                {#if hasReset}
                  <button
                    type="button"
                    class="quota-bucket"
                    aria-describedby={tooltip?.key === tipKey
                      ? "quota-tooltip"
                      : undefined}
                    onmouseenter={(e) => showTooltip(e, tipKey, bucket)}
                    onmouseleave={hideTooltip}
                    onfocus={(e) => showTooltip(e, tipKey, bucket)}
                    onblur={hideTooltip}
                    onkeydown={(e) => {
                      if (e.key === "Escape") {
                        hideTooltip();
                      }
                    }}
                  >
                    {@render quotaBucketBody(bucket, pct)}
                  </button>
                {:else}
                  <div class="quota-bucket">
                    {@render quotaBucketBody(bucket, pct)}
                  </div>
                {/if}
              {/each}
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </section>

  {#if authState.status !== "idle"}
    <section class="auth-sidebar-card" aria-label="Sign in">
      {#if authState.status === "waiting"}
        <div class="auth-sidebar-waiting" role="status">
          <span class="pulse-dot" aria-hidden="true"></span>
          <span>Waiting for browser sign-in...</span>
        </div>
        <div class="auth-sidebar-actions auth-sidebar-actions-two">
          <button
            type="button"
            class="btn auth-sidebar-btn"
            onclick={() => vscode.postMessage({ type: "openLogin" })}
          >
            Open form
          </button>
          <button
            type="button"
            class="btn auth-sidebar-btn"
            onclick={() => vscode.postMessage({ type: "cancelLogin" })}
          >
            Cancel
          </button>
        </div>
      {:else}
        <h2 class="auth-sidebar-title">Sign in required</h2>
        {#if authState.status === "error"}
          <p class="auth-sidebar-error" role="alert">{authState.message}</p>
        {:else}
          <p class="auth-sidebar-text">
            {isRawRpcAuthMessage(authState.message)
              ? "Connect your Google account to use Agy Code."
              : authState.message}
          </p>
        {/if}
        <div class="auth-sidebar-actions">
          <button
            type="button"
            class="btn btn-primary auth-sidebar-btn"
            onclick={() =>
              vscode.postMessage({ type: "startLogin", mode: "browser" })}
          >
            Sign in in browser
          </button>
          <button
            type="button"
            class="btn auth-sidebar-btn"
            onclick={() => vscode.postMessage({ type: "openLogin" })}
          >
            Open form
          </button>
        </div>
      {/if}
    </section>
  {/if}

  <div class="session-list">
    {#if activeSessions.length === 0}
      {#if sessionsLoading}
        <div class="loading-list" role="status" aria-label="Loading sessions">
          <span>Loading sessions…</span>
        </div>
      {:else}
        <div class="empty-list">No sessions yet</div>
      {/if}
    {:else if pinnedSessions.length > 0}
      <div class="session-section-label">Pinned</div>
      {#each pinnedSessions as session (session.sessionId)}
        {@render sessionRow(session, false)}
      {/each}
      {#if unpinnedSessions.length > 0}
        <div class="session-section-divider" aria-hidden="true"></div>
        {#each unpinnedSessions as session (session.sessionId)}
          {@render sessionRow(session, false)}
        {/each}
      {/if}
    {:else}
      {#each activeSessions as session (session.sessionId)}
        {@render sessionRow(session, false)}
      {/each}
    {/if}
  </div>

  <footer class="archived-footer">
    <button
      type="button"
      class="archived-toggle"
      aria-expanded={archivedOpen}
      onclick={() => (archivedOpen = !archivedOpen)}
    >
      <span class="archived-left">
        <svg
          class="chevron"
          class:open={archivedOpen}
          width="11"
          height="11"
          viewBox="0 0 16 16"
          fill="none"
        >
          <path
            d="M6 4.5 10 8l-4 3.5"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span>Archived sessions</span>
      </span>
      <span class="archived-count">{archivedSessions.length}</span>
    </button>

    {#if archivedOpen}
      <div class="archived-list">
        {#if archivedSessions.length === 0}
          <div class="archived-empty">No archived sessions</div>
        {:else}
          {#each archivedSessions as session (session.sessionId)}
            {@render sessionRow(session, true)}
          {/each}
        {/if}
      </div>
    {/if}
  </footer>
</div>

{#if tooltip}
  <div
    id="quota-tooltip"
    bind:this={tooltipEl}
    class="quota-tooltip"
    class:is-ready={tooltipPos !== null}
    role="tooltip"
    style:left={tooltipPos ? `${tooltipPos.left}px` : "0px"}
    style:top={tooltipPos ? `${tooltipPos.top}px` : "0px"}
  >
    {tooltip.text}
  </div>
{/if}

<style>
  .sidebar-shell {
    display: flex;
    flex-direction: column;
    height: 100%;
    width: 100%;
    background: var(--agy-bg-sidebar);
    color: var(--agy-fg);
    overflow: hidden;
  }

  .status-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
    font-size: 11.5px;
    border-bottom: 1px solid var(--agy-border);
    flex-shrink: 0;
  }

  .status-error {
    background: color-mix(in srgb, var(--agy-danger) 8%, transparent);
    color: var(--agy-danger);
  }

  .status-starting {
    justify-content: flex-start;
    color: var(--agy-fg-muted);
  }

  .status-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .status-btn {
    height: 22px;
    padding: 0 8px;
    font-size: 11px;
    flex-shrink: 0;
  }

  .top-controls {
    padding: 6px;
    border-bottom: 1px solid var(--agy-border);
    flex-shrink: 0;
  }

  .new-session-btn {
    width: 100%;
    height: 30px;
    padding: 0 8px;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 7px;
    border-radius: var(--agy-r-md);
    background: transparent;
    color: var(--agy-fg);
    font-size: 13px;
    font-weight: 450;
    transition: background 100ms ease;
  }

  .new-session-btn svg {
    color: var(--agy-fg-muted);
    transition: color 100ms ease;
  }

  .new-session-btn:hover {
    background: var(--agy-surface-hover);
  }

  .new-session-btn:hover svg {
    color: var(--agy-fg);
  }

  .quota-panel {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px 12px 8px 14px;
    border-bottom: 1px solid var(--agy-border);
    flex-shrink: 0;
  }

  .quota-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 20px;
  }

  .quota-heading {
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    line-height: 1.2;
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .quota-header-right {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 100%;
    min-width: 0;
  }

  .quota-status {
    font-size: 11px;
    line-height: 1.2;
    transform: translateY(-0.5px);
    color: var(--agy-fg-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .quota-status.is-error {
    color: var(--agy-danger);
  }

  .quota-refresh {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    margin-right: -4px;
    border-radius: var(--agy-r-sm);
    color: var(--agy-fg-subtle);
    transition: background 100ms ease, color 100ms ease;
  }

  .quota-refresh:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .quota-refresh.spinning svg {
    animation: quota-spin 0.9s linear infinite;
  }

  @keyframes quota-spin {
    to {
      transform: rotate(360deg);
    }
  }

  .quota-groups {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .quota-group {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .quota-group-name {
    font-size: 11.5px;
    line-height: 1.2;
    color: var(--agy-fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .quota-buckets {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .quota-bucket {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    min-width: 0;
    width: 100%;
    text-align: left;
    cursor: default;
    border-radius: var(--agy-r-sm);
  }

  .quota-bucket:focus-visible {
    outline: 1px solid var(--agy-border-focus);
    outline-offset: 2px;
  }

  .quota-bucket-meta {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px;
    font-size: 11px;
    line-height: 1.15;
  }

  .quota-window {
    color: var(--agy-fg-subtle);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .quota-pct {
    color: var(--agy-fg);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }

  .quota-bar {
    width: 100%;
    height: 3px;
    border-radius: 99px;
    background: var(--agy-surface-2);
    overflow: hidden;
  }

  .quota-fill {
    height: 100%;
    border-radius: 99px;
    background: color-mix(in srgb, var(--vscode-button-background, #0e639c) 85%, var(--agy-fg));
    transition: width 180ms ease;
  }

  .quota-fill.is-warn {
    background: var(--vscode-charts-yellow, #cca700);
  }

  .quota-fill.is-danger {
    background: var(--agy-danger);
  }

  .quota-tooltip {
    position: fixed;
    z-index: 60;
    pointer-events: none;
    max-width: calc(100vw - 16px);
    overflow: hidden;
    text-overflow: ellipsis;
    padding: 4px 8px;
    border-radius: var(--agy-r-sm);
    background: var(--agy-menu-bg);
    color: var(--agy-fg);
    border: 1px solid var(--agy-border-strong);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.16), 0 1px 3px rgba(0, 0, 0, 0.12);
    font-size: 11px;
    line-height: 1.3;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    visibility: hidden;
  }

  .quota-tooltip.is-ready {
    visibility: visible;
    animation: quota-tooltip-in 110ms ease forwards;
  }

  @keyframes quota-tooltip-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  .session-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .session-section-label {
    padding: 4px 8px 4px;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    line-height: 1.2;
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .session-section-divider {
    height: 1px;
    margin: 4px 6px 4px 8px;
    background: var(--agy-border);
    flex-shrink: 0;
  }

  .empty-list {
    padding: 24px 12px;
    text-align: center;
    font-size: 12px;
    color: var(--agy-fg-subtle);
  }

  .loading-list {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px 12px;
    font-size: 12px;
    color: var(--agy-fg-subtle);
  }

  .session-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 28px;
    flex-shrink: 0;
    padding: 0 6px 0 8px;
    border-radius: var(--agy-r-md);
    transition: background 100ms ease;
  }

  .session-row:hover {
    background: var(--agy-surface-hover);
  }

  .session-row.is-active {
    background: var(--agy-surface-2);
    color: var(--agy-fg);
  }

  .session-row.is-active:hover {
    background: var(--agy-surface-active);
  }

  .session-row.is-archived {
    color: var(--agy-fg-muted);
  }

  .session-row.is-archived:hover {
    color: var(--agy-fg);
  }

  .session-main {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1;
    min-width: 0;
    height: 100%;
    text-align: left;
  }

  .session-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12.5px;
  }

  .pin-indicator {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .session-time {
    font-size: 11px;
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .session-actions {
    display: none;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .session-row:hover .pin-indicator,
  .session-row:focus-within .pin-indicator,
  .session-row:hover .session-time,
  .session-row:focus-within .session-time {
    display: none;
  }

  .session-row:hover .session-actions,
  .session-row:focus-within .session-actions {
    display: flex;
  }

  .row-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: var(--agy-r-sm);
    color: var(--agy-fg-muted);
    transition: background 100ms ease, color 100ms ease;
  }

  .row-icon:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .row-icon-danger:hover {
    color: var(--agy-danger);
  }

  .inline-input {
    width: 100%;
    height: 22px;
    padding: 0 6px;
    border-radius: var(--agy-r-sm);
    border: 1px solid var(--agy-border-focus);
    background: var(--agy-surface-1);
    color: var(--agy-fg);
    font-size: 12.5px;
    outline: none;
  }

  .chevron {
    transition: transform 120ms ease;
    flex-shrink: 0;
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .archived-footer {
    border-top: 1px solid var(--agy-border);
    padding: 6px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .archived-toggle {
    width: 100%;
    height: 28px;
    padding: 0 8px;
    border-radius: var(--agy-r-md);
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12px;
    color: var(--agy-fg-muted);
    transition: background 100ms ease, color 100ms ease;
  }

  .archived-toggle:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .archived-left {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .archived-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--agy-surface-2);
    color: var(--agy-fg-muted);
    font-size: 11px;
    font-weight: 500;
  }

  .archived-list {
    max-height: 180px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .archived-empty {
    padding: 4px 8px;
    font-size: 11.5px;
    color: var(--agy-fg-subtle);
  }

  .auth-sidebar-card {
    margin: 8px 8px 2px;
    padding: 10px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex-shrink: 0;
  }

  .auth-sidebar-title {
    font-size: 12.5px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--agy-fg);
  }

  .auth-sidebar-text {
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--agy-fg-muted);
    word-break: break-word;
  }

  .auth-sidebar-error {
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--agy-danger);
    word-break: break-word;
  }

  .auth-sidebar-waiting {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    font-size: 12px;
    line-height: 1.35;
    color: var(--agy-fg);
  }

  .auth-sidebar-waiting .pulse-dot {
    margin-top: 5px;
  }

  .auth-sidebar-actions {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 100%;
  }

  .auth-sidebar-actions-two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }

  .auth-sidebar-btn {
    width: 100%;
    height: 26px;
    padding: 0 8px;
    font-size: 11.5px;
    justify-content: center;
    white-space: nowrap;
  }
</style>
