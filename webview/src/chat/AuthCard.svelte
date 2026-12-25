<script lang="ts">
  import type { AuthLoginMode, AuthUiState } from "../../../src/types";

  interface Props {
    auth: AuthUiState;
    onStartLogin: (mode: AuthLoginMode) => void;
    onSubmitCode: (code: string) => void;
    onCancelLogin: () => void;
    onCheckStatus: () => void;
    onOpenUrl: (url: string) => void;
  }

  let {
    auth,
    onStartLogin,
    onSubmitCode,
    onCancelLogin,
    onCheckStatus,
    onOpenUrl,
  }: Props = $props();

  let codeDraft = $state("");
  let copied = $state(false);
  let copiedTimer: number | null = null;

  function clearCopiedTimer(): void {
    if (copiedTimer !== null) {
      window.clearTimeout(copiedTimer);
      copiedTimer = null;
    }
  }

  $effect(() => {
    const status = auth.status;
    const mode = status === "waiting" ? auth.mode : undefined;
    const url = status === "waiting" ? auth.url : undefined;
    void url;
    if (status !== "waiting" || mode !== "code") {
      codeDraft = "";
    }
    copied = false;
    clearCopiedTimer();
    return () => clearCopiedTimer();
  });

  function isRawRpcMessage(message?: string): boolean {
    if (!message) {
      return true;
    }
    const trimmed = message.trim();
    if (!trimmed) {
      return true;
    }
    return /-32000\b/i.test(trimmed) || /authentication required/i.test(trimmed);
  }

  const requiredNote = $derived.by(() => {
    if (auth.status !== "required") {
      return null;
    }
    return isRawRpcMessage(auth.message) ? null : auth.message?.trim() || null;
  });

  const canSubmitCode = $derived(codeDraft.trim().length > 0);

  function handleCodeSubmit(event: SubmitEvent): void {
    event.preventDefault();
    const trimmed = codeDraft.trim();
    if (!trimmed) {
      return;
    }
    onSubmitCode(trimmed);
  }

  async function handleCopyLink(url: string): Promise<void> {
    try {
      await navigator.clipboard?.writeText(url);
    } catch {
      // Clipboard API may be restricted in headless/sandboxed frames
    }
    clearCopiedTimer();
    copied = true;
    copiedTimer = window.setTimeout(() => {
      copied = false;
      copiedTimer = null;
    }, 1500);
  }
</script>

<section class="auth-card" aria-label="Sign in to Antigravity">
  <div class="auth-head">
    <span class="auth-logo" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path
          d="M12 2.5C12.7 8.1 15.9 11.3 21.5 12C15.9 12.7 12.7 15.9 12 21.5C11.3 15.9 8.1 12.7 2.5 12C8.1 11.3 11.3 8.1 12 2.5Z"
          fill="currentColor"
        />
      </svg>
    </span>
    <div class="auth-head-text">
      <h2 class="auth-title">Sign in to Antigravity</h2>
      <p class="auth-subtitle">
        Authenticate with your Google account in your default browser to connect
        Agy Code.
      </p>
    </div>
  </div>

  {#if auth.status === "required"}
    {#if requiredNote}
      <p class="auth-note">{requiredNote}</p>
    {/if}

    <div class="auth-actions">
      <button
        type="button"
        class="btn btn-primary auth-btn"
        onclick={() => onStartLogin("browser")}
      >
        <span>Continue with Google in browser</span>
        <svg
          width="13"
          height="13"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M6.5 3.5H3.8a1.3 1.3 0 0 0-1.3 1.3v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5M9.5 2.5h4v4M13.3 2.7 7.5 8.5"
            stroke="currentColor"
            stroke-width="1.35"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>

      <div class="auth-row-two">
        <button
          type="button"
          class="btn auth-btn auth-subtle-btn"
          onclick={() => onStartLogin("code")}
        >
          Sign in with code
        </button>
        <button
          type="button"
          class="btn auth-btn auth-subtle-btn"
          onclick={onCheckStatus}
        >
          Check status
        </button>
      </div>
    </div>
  {:else if auth.status === "waiting"}
    <div class="auth-status-row" role="status">
      <span class="pulse-dot" aria-hidden="true"></span>
      <span class="auth-status-text">
        {auth.message || "Waiting for sign-in to complete in your browser..."}
      </span>
    </div>

    {#if auth.mode === "code"}
      <form class="auth-actions" onsubmit={handleCodeSubmit}>
        <input
          type="text"
          class="auth-code-input"
          bind:value={codeDraft}
          placeholder="Paste authorization code or callback URL"
          aria-label="Authorization code or callback URL"
          autocomplete="off"
          spellcheck="false"
        />
        <button
          type="submit"
          class="btn btn-primary auth-btn"
          disabled={!canSubmitCode}
        >
          Submit code
        </button>
        {#if auth.url}
          {@const authUrl = auth.url}
          <div class="auth-row-two">
            <button
              type="button"
              class="btn auth-btn auth-subtle-btn"
              onclick={() => onOpenUrl(authUrl)}
            >
              <span>Open in browser</span>
              <svg
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M6.5 3.5H3.8a1.3 1.3 0 0 0-1.3 1.3v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5M9.5 2.5h4v4M13.3 2.7 7.5 8.5"
                  stroke="currentColor"
                  stroke-width="1.35"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              class="btn auth-btn auth-subtle-btn"
              onclick={() => void handleCopyLink(authUrl)}
            >
              {copied ? "Copied" : "Copy link"}
            </button>
          </div>
        {/if}
        <button
          type="button"
          class="btn auth-btn auth-subtle-btn"
          onclick={onCancelLogin}
        >
          Cancel
        </button>
      </form>
    {:else}
      <div class="auth-actions">
        {#if auth.url}
          {@const authUrl = auth.url}
          <button
            type="button"
            class="btn btn-primary auth-btn"
            onclick={() => onOpenUrl(authUrl)}
          >
            <span>Open in browser</span>
            <svg
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M6.5 3.5H3.8a1.3 1.3 0 0 0-1.3 1.3v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5M9.5 2.5h4v4M13.3 2.7 7.5 8.5"
                stroke="currentColor"
                stroke-width="1.35"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <div class="auth-row-two">
            <button
              type="button"
              class="btn auth-btn auth-subtle-btn"
              onclick={() => void handleCopyLink(authUrl)}
            >
              {copied ? "Copied" : "Copy link"}
            </button>
            <button
              type="button"
              class="btn auth-btn auth-subtle-btn"
              onclick={onCancelLogin}
            >
              Cancel
            </button>
          </div>
        {:else}
          <button
            type="button"
            class="btn auth-btn auth-subtle-btn"
            onclick={onCancelLogin}
          >
            Cancel
          </button>
        {/if}
      </div>
    {/if}
  {:else if auth.status === "error"}
    <div class="auth-error-box" role="alert">
      {auth.message}
    </div>

    <div class="auth-actions">
      <button
        type="button"
        class="btn btn-primary auth-btn"
        onclick={() => onStartLogin(auth.mode ?? "browser")}
      >
        Try again
      </button>
      <div class="auth-row-two">
        <button
          type="button"
          class="btn auth-btn auth-subtle-btn"
          onclick={() => onStartLogin("code")}
        >
          Sign in with code
        </button>
        <button
          type="button"
          class="btn auth-btn auth-subtle-btn"
          onclick={onCheckStatus}
        >
          Check status
        </button>
      </div>
    </div>
  {/if}
</section>

<style>
  .auth-card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: 100%;
    padding: 16px;
    border-radius: var(--agy-r-lg);
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
    color: var(--agy-fg);
    text-align: left;
  }

  .auth-head {
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }

  .auth-logo {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    color: var(--agy-fg);
    flex-shrink: 0;
  }

  .auth-head-text {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }

  .auth-title {
    font-size: 14px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--agy-fg);
  }

  .auth-subtitle {
    font-size: 12px;
    line-height: 1.45;
    color: var(--agy-fg-muted);
  }

  .auth-note {
    font-size: 12px;
    line-height: 1.45;
    color: var(--agy-fg-subtle);
    padding: 6px 9px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
  }

  .auth-actions {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }

  .auth-row-two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    width: 100%;
  }

  .auth-btn {
    width: 100%;
    height: 30px;
    padding: 0 12px;
    justify-content: center;
    white-space: nowrap;
  }

  .auth-subtle-btn {
    background: transparent;
    color: var(--agy-fg-muted);
    border-color: var(--agy-border);
  }

  .auth-subtle-btn:hover:not(:disabled) {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
    border-color: var(--agy-border-strong);
  }

  .auth-status-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 10px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    font-size: 12px;
    line-height: 1.45;
    color: var(--agy-fg);
  }

  .auth-status-row .pulse-dot {
    margin-top: 5.5px;
  }

  .auth-status-text {
    min-width: 0;
    word-break: break-word;
  }

  .auth-code-input {
    width: 100%;
    height: 30px;
    padding: 0 10px;
    border-radius: var(--agy-r-md);
    border: 1px solid var(--agy-border);
    background: var(--agy-bg);
    color: var(--agy-fg);
    font-family: var(--agy-mono);
    font-size: 12px;
  }

  .auth-code-input::placeholder {
    font-family: var(--agy-font);
    color: var(--agy-fg-subtle);
  }

  .auth-code-input:focus {
    outline: none;
    border-color: var(--agy-border-focus);
  }

  .auth-error-box {
    padding: 8px 10px;
    border-radius: var(--agy-r-md);
    border: 1px solid color-mix(in srgb, var(--agy-danger) 35%, transparent);
    background: color-mix(in srgb, var(--agy-danger) 8%, transparent);
    color: var(--agy-danger);
    font-size: 12px;
    line-height: 1.45;
    word-break: break-word;
  }
</style>
