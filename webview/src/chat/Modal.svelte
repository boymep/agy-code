<script lang="ts">
  import { BYPASS_MODE_ID } from "../../../src/permissions";
  import type {
    ArtifactEntry,
    BuiltinModalKind,
    ConfigOption,
    ExtensionSettingKey,
    ExtensionSettings,
    McpServer,
    ModalErrorAction,
    ModeOption,
    PermissionRuleBucket,
    PermissionsConfig,
    PluginEntry,
    QueueBehavior,
    QuotaGroup,
    RemoteControlStatus,
    SlashCommand,
    Usage,
  } from "../../../src/types";

  interface Props {
    kind: BuiltinModalKind;
    loading: boolean;
    error: string | null;
    errorAction: ModalErrorAction | null;
    modes: ModeOption[];
    currentModeId: string;
    configOptions: ConfigOption[];
    commands: SlashCommand[];
    usage?: Usage;
    permissions: PermissionsConfig | null;
    mcp: { servers: McpServer[]; configPath: string } | null;
    plugins: PluginEntry[] | null;
    usageGroups: QuotaGroup[] | null;
    settings: {
      settings: ExtensionSettings;
      settingsPath: string;
      mcpConfigPath: string;
    } | null;
    remote: RemoteControlStatus | null;
    artifacts?: {
      sessionId: string;
      dir: string;
      items: ArtifactEntry[];
    } | null;
    onClose: () => void;
    onRefresh: () => void;
    onOpenBuiltin: (name: string) => void;
    onOpenFile: (path: string) => void;
    onOpenArtifact?: (path: string, mode: "preview" | "source") => void;
    onOpenVsCodeSettings: () => void;
    onReloadWindow: () => void;
    onRestartServer: () => void;
    onStartRemote: (name?: string, sessionOnly?: boolean) => void;
    onRestartRemote: () => void;
    onStopRemote: () => void;
    onOpenUrl: (url: string) => void;
    onCopy: (text: string) => void;
    onSetMode: (modeId: string) => void;
    onSetConfig: (configId: string, value: string) => void;
    onAddPermissionRule: (bucket: PermissionRuleBucket, rule: string) => void;
    onRemovePermissionRule: (bucket: PermissionRuleBucket, rule: string) => void;
    onSetPermissionFlag: (
      flag: "allowNonWorkspaceAccess" | "enableTerminalSandbox",
      value: boolean
    ) => void;
    onToggleMcp: (name: string, enabled: boolean) => void;
    onAddMcp: (
      name: string,
      transport: "stdio" | "http",
      target: string,
      args: string[]
    ) => void;
    onRemoveMcp: (name: string) => void;
    onTogglePlugin: (name: string, enabled: boolean) => void;
    onUpdateSetting: (
      key: ExtensionSettingKey,
      value: string | boolean
    ) => void;
  }

  const TITLES: Record<BuiltinModalKind, string> = {
    permissions: "Permissions",
    mcp: "MCP Servers",
    plugins: "Plugins",
    models: "Models",
    usage: "Usage & Limits",
    settings: "Settings",
    remote: "Remote control",
    artifact: "Artifacts",
    help: "Help",
  };

  const DEFAULT_MODES: { id: string; label: string }[] = [
    { id: "default", label: "Default" },
    { id: "accept-edits", label: "Accept edits" },
    { id: "auto", label: "Auto" },
    { id: "plan", label: "Plan" },
    { id: BYPASS_MODE_ID, label: "Bypass permissions" },
  ];

  const QUEUE_BEHAVIORS: { id: QueueBehavior; label: string }[] = [
    { id: "interrupt", label: "Send immediately" },
    { id: "queue", label: "Queue" },
  ];

  const HELP_PANELS: { name: string; desc: string }[] = [
    { name: "permissions", desc: "Session mode and allow/ask/deny rules" },
    { name: "mcp", desc: "View, toggle, add, or remove MCP servers" },
    { name: "plugins", desc: "View and toggle installed plugins" },
    { name: "models", desc: "Search and switch model and thinking level" },
    { name: "usage", desc: "Context window and 5h/weekly quota limits" },
    { name: "settings", desc: "Extension settings and config files" },
    { name: "remote", desc: "Start or stop mobile and web remote control" },
    { name: "artifact", desc: "View and open markdown artifacts from this session" },
  ];

  const SHORTCUTS: { keys: string[]; label: string }[] = [
    { keys: ["⌘", "Esc"], label: "Focus / unfocus chat" },
    { keys: ["Shift", "Tab"], label: "Cycle mode" },
    { keys: ["⌘", "Shift", "L"], label: "New session" },
    { keys: ["Shift", "Enter"], label: "New line" },
    { keys: ["Esc"], label: "Close modal / stop" },
  ];

  let {
    kind,
    loading,
    error,
    errorAction,
    modes,
    currentModeId,
    configOptions,
    commands,
    usage,
    permissions,
    mcp,
    plugins,
    usageGroups,
    settings,
    remote,
    artifacts = null,
    onClose,
    onRefresh,
    onOpenBuiltin,
    onOpenFile,
    onOpenArtifact,
    onOpenVsCodeSettings,
    onReloadWindow,
    onRestartServer,
    onStartRemote,
    onRestartRemote,
    onStopRemote,
    onOpenUrl,
    onCopy,
    onSetMode,
    onSetConfig,
    onAddPermissionRule,
    onRemovePermissionRule,
    onSetPermissionFlag,
    onToggleMcp,
    onAddMcp,
    onRemoveMcp,
    onTogglePlugin,
    onUpdateSetting,
  }: Props = $props();

  let ruleBucket = $state<PermissionRuleBucket>("allow");
  let ruleDraft = $state("");

  let mcpFormOpen = $state(false);
  let mcpName = $state("");
  let mcpTransport = $state<"stdio" | "http">("stdio");
  let mcpTarget = $state("");
  let mcpArgs = $state("");

  let modelQuery = $state("");

  let remoteName = $state("");
  let remoteNameDirty = $state(false);
  let remoteSessionOnly = $state(false);
  let remoteAction = $state<"start" | "restart" | "stop" | null>(null);
  let copiedUrl = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  const title = $derived(TITLES[kind]);
  const canRefresh = $derived(kind !== "models" && kind !== "help");

  const modelOption = $derived(
    configOptions.find((o) => o.id === "model" || o.category === "model")
  );

  const thoughtOption = $derived(
    configOptions.find(
      (o) =>
        o.id === "thought_level" ||
        o.category === "thought_level" ||
        o.id.toLowerCase().includes("thought")
    )
  );

  const filteredModels = $derived.by(() => {
    if (!modelOption) {
      return [];
    }
    const q = modelQuery.trim().toLowerCase();
    if (!q) {
      return modelOption.options;
    }
    return modelOption.options.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.value.toLowerCase().includes(q) ||
        (c.description?.toLowerCase().includes(q) ?? false)
    );
  });

  const activeRules = $derived.by(() => {
    if (!permissions) {
      return [];
    }
    return permissions[ruleBucket];
  });

  const sessionModes = $derived<ModeOption[]>(
    modes.length > 0
      ? modes
      : DEFAULT_MODES.map((m) => ({ id: m.id, name: m.label }))
  );

  const hasFooter = $derived.by(() => {
    if (kind === "permissions") {
      return Boolean(permissions?.settingsPath);
    }
    if (kind === "mcp" || kind === "plugins") {
      return true;
    }
    if (kind === "settings") {
      return true;
    }
    return false;
  });

  $effect(() => {
    kind;
    ruleBucket = "allow";
    ruleDraft = "";
    mcpFormOpen = false;
    mcpName = "";
    mcpTransport = "stdio";
    mcpTarget = "";
    mcpArgs = "";
    modelQuery = "";
    remoteName = "";
    remoteNameDirty = false;
    remoteSessionOnly = false;
    remoteAction = null;
    copiedUrl = false;
  });

  $effect(() => {
    if (!loading) {
      remoteAction = null;
    }
  });

  $effect(() => {
    const instanceName = remote?.instanceName;
    if (kind === "remote" && !remoteNameDirty && instanceName) {
      remoteName = instanceName;
    }
  });

  $effect(() => {
    return () => {
      if (copyTimer !== null) {
        clearTimeout(copyTimer);
      }
    };
  });

  $effect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  });

  function focusOnMount(node: HTMLElement): void {
    queueMicrotask(() => node.focus());
  }

  function submitRule(event: SubmitEvent): void {
    event.preventDefault();
    const rule = ruleDraft.trim();
    if (!rule) {
      return;
    }
    onAddPermissionRule(ruleBucket, rule);
    ruleDraft = "";
  }

  function submitMcp(event: SubmitEvent): void {
    event.preventDefault();
    const name = mcpName.trim();
    const target = mcpTarget.trim();
    if (!name || !target) {
      return;
    }
    const args =
      mcpTransport === "stdio" && mcpArgs.trim()
        ? mcpArgs.trim().split(/\s+/)
        : [];
    onAddMcp(name, mcpTransport, target, args);
    mcpName = "";
    mcpTarget = "";
    mcpArgs = "";
    mcpFormOpen = false;
  }

  function clampPercent(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return Math.max(0, Math.min(100, Math.round(value)));
  }

  function windowLabel(win: string): string {
    if (win === "weekly") {
      return "Weekly";
    }
    if (win === "5h") {
      return "5h";
    }
    return win;
  }

  function formatResetIn(iso: string): string {
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) {
      return iso;
    }
    const totalMinutes = Math.max(0, Math.ceil((ms - Date.now()) / 60000));
    if (totalMinutes === 0) {
      return "resets soon";
    }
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
    return `resets in ${parts.join(" ")}`;
  }

  function handleModelSearchKey(event: KeyboardEvent): void {
    if (event.key === "Enter" && modelOption && filteredModels.length > 0) {
      event.preventDefault();
      onSetConfig(modelOption.id, filteredModels[0].value);
    }
  }

  function submitStartRemote(event: SubmitEvent): void {
    event.preventDefault();
    if (loading) {
      return;
    }
    remoteAction = "start";
    const trimmed = remoteName.trim();
    onStartRemote(trimmed || undefined, remoteSessionOnly);
  }

  function triggerRestartRemote(): void {
    if (loading) {
      return;
    }
    remoteAction = "restart";
    onRestartRemote();
  }

  function triggerStopRemote(): void {
    if (loading) {
      return;
    }
    remoteAction = "stop";
    onStopRemote();
  }

  function copyRemoteUrl(url: string): void {
    onCopy(url);
    copiedUrl = true;
    if (copyTimer !== null) {
      clearTimeout(copyTimer);
    }
    copyTimer = setTimeout(() => {
      copiedUrl = false;
      copyTimer = null;
    }, 1500);
  }

  function formatRelativeTime(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) {
      return "";
    }
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) {
      return "now";
    }
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) {
      return `${diffMin}m ago`;
    }
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) {
      return `${diffHour}h ago`;
    }
    const diffDay = Math.floor(diffHour / 24);
    if (diffDay === 1) {
      return "Yesterday";
    }
    if (diffDay < 7) {
      return `${diffDay}d ago`;
    }
    return new Date(ms).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  }

  function formatSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) {
      return "";
    }
    if (bytes < 1024) {
      return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
</script>

{#snippet toggleSwitch(checked: boolean, label: string, onToggle: () => void)}
  <button
    type="button"
    role="switch"
    class="toggle"
    class:on={checked}
    aria-checked={checked}
    aria-label={label}
    onclick={onToggle}
  >
    <span class="toggle-knob"></span>
  </button>
{/snippet}

<div class="modal-backdrop">
  <button
    type="button"
    class="backdrop-hit"
    tabindex="-1"
    aria-label="Close modal"
    onclick={onClose}
  ></button>

  <div
    class="modal-card"
    role="dialog"
    aria-modal="true"
    aria-label={title}
    tabindex="-1"
  >
    <header class="modal-head">
      <h2 class="modal-title">{title}</h2>
      <div class="modal-head-actions">
        {#if canRefresh}
          <button
            type="button"
            class="icon-btn"
            class:spinning={loading}
            title="Refresh"
            aria-label="Refresh"
            disabled={loading}
            onclick={onRefresh}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <path
                d="M13 8a5 5 0 1 1-1.35-3.42M13 2.8v2.6h-2.6"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        {/if}
        <button
          type="button"
          class="icon-btn"
          title="Close (Esc)"
          aria-label="Close"
          onclick={onClose}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
            <path
              d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </div>
    </header>

    <div class="modal-body">
      {#if error}
        <div class="modal-error" role="alert">
          <span class="modal-error-text">{error}</span>
          {#if errorAction === "reloadWindow"}
            <button
              type="button"
              class="btn modal-error-btn"
              onclick={onReloadWindow}
            >
              Reload window
            </button>
          {/if}
        </div>
      {/if}

      {#if kind === "permissions"}
        <section class="section">
          <div class="section-head">
            <span class="section-label">Session mode</span>
          </div>
          <div class="pill-group">
            {#each sessionModes as mode (mode.id)}
              <button
                type="button"
                class="seg-pill"
                class:active={mode.id === currentModeId}
                class:is-bypass={mode.id === BYPASS_MODE_ID}
                title={mode.description}
                onclick={() => onSetMode(mode.id)}
              >
                {mode.name}
              </button>
            {/each}
          </div>
        </section>

        {#if loading && !permissions}
          <div class="empty-note">Loading…</div>
        {:else if permissions}
          {@const perms = permissions}
          <section class="section">
            <div class="section-head">
              <span class="section-label">Global flags</span>
            </div>
            <div class="row-list">
              <div class="item-row">
                <div class="row-info">
                  <span class="row-title">Allow non-workspace file access</span>
                </div>
                {@render toggleSwitch(
                  perms.allowNonWorkspaceAccess,
                  "Allow non-workspace file access",
                  () =>
                    onSetPermissionFlag(
                      "allowNonWorkspaceAccess",
                      !perms.allowNonWorkspaceAccess
                    )
                )}
              </div>
              <div class="item-row">
                <div class="row-info">
                  <span class="row-title">Terminal sandbox</span>
                </div>
                {@render toggleSwitch(
                  perms.enableTerminalSandbox,
                  "Terminal sandbox",
                  () =>
                    onSetPermissionFlag(
                      "enableTerminalSandbox",
                      !perms.enableTerminalSandbox
                    )
                )}
              </div>
            </div>
          </section>

          <section class="section">
            <div class="section-head">
              <span class="section-label">Rules</span>
              <span class="section-meta">Deny &gt; Ask &gt; Allow</span>
            </div>

            <div class="tab-bar" role="tablist" aria-label="Rule buckets">
              <button
                type="button"
                role="tab"
                class="tab-btn"
                class:active={ruleBucket === "allow"}
                aria-selected={ruleBucket === "allow"}
                onclick={() => (ruleBucket = "allow")}
              >
                Allow ({perms.allow.length})
              </button>
              <button
                type="button"
                role="tab"
                class="tab-btn"
                class:active={ruleBucket === "ask"}
                aria-selected={ruleBucket === "ask"}
                onclick={() => (ruleBucket = "ask")}
              >
                Ask ({perms.ask.length})
              </button>
              <button
                type="button"
                role="tab"
                class="tab-btn"
                class:active={ruleBucket === "deny"}
                aria-selected={ruleBucket === "deny"}
                onclick={() => (ruleBucket = "deny")}
              >
                Deny ({perms.deny.length})
              </button>
            </div>

            <form class="inline-form" onsubmit={submitRule}>
              <input
                type="text"
                class="text-input"
                bind:value={ruleDraft}
                placeholder="e.g. command(npm test*) or mcp(github/*)"
                aria-label="New permission rule"
              />
              <button
                type="submit"
                class="btn btn-primary"
                disabled={!ruleDraft.trim()}
              >
                Add
              </button>
            </form>

            {#if activeRules.length === 0}
              <div class="empty-note">No {ruleBucket} rules</div>
            {:else}
              <div class="row-list">
                {#each activeRules as rule (rule)}
                  <div class="item-row compact">
                    <span class="mono-text" title={rule}>{rule}</span>
                    <button
                      type="button"
                      class="remove-btn"
                      title="Remove rule"
                      aria-label={`Remove ${rule}`}
                      onclick={() => onRemovePermissionRule(ruleBucket, rule)}
                    >
                      <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
                        <path
                          d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"
                          stroke="currentColor"
                          stroke-width="1.5"
                          stroke-linecap="round"
                        />
                      </svg>
                    </button>
                  </div>
                {/each}
              </div>
            {/if}
          </section>
        {/if}
      {:else if kind === "mcp"}
        {#if loading && !mcp}
          <div class="empty-note">Loading…</div>
        {:else}
          {@const servers = mcp?.servers ?? []}
          {#if servers.length === 0}
            <div class="empty-note">No MCP servers configured</div>
          {:else}
            <div class="row-list">
              {#each servers as server (server.name)}
                <div class="item-row">
                  <div class="row-info">
                    <div class="row-title-line">
                      <span class="row-title">{server.name}</span>
                      <span class="meta-pill">{server.type}</span>
                    </div>
                    <span class="row-sub mono-sub" title={server.target}>
                      {server.target}
                    </span>
                  </div>
                  <div class="row-actions">
                    {@render toggleSwitch(
                      server.enabled,
                      `Toggle ${server.name}`,
                      () => onToggleMcp(server.name, !server.enabled)
                    )}
                    <button
                      type="button"
                      class="remove-btn"
                      title="Remove server"
                      aria-label={`Remove ${server.name}`}
                      onclick={() => onRemoveMcp(server.name)}
                    >
                      <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
                        <path
                          d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"
                          stroke="currentColor"
                          stroke-width="1.5"
                          stroke-linecap="round"
                        />
                      </svg>
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}

          <div class="add-block">
            <button
              type="button"
              class="ghost-btn"
              onclick={() => (mcpFormOpen = !mcpFormOpen)}
            >
              {mcpFormOpen ? "− Hide form" : "+ Add server"}
            </button>

            {#if mcpFormOpen}
              <form class="mcp-form" onsubmit={submitMcp}>
                <div class="form-row">
                  <label class="field">
                    <span class="field-label">Name</span>
                    <input
                      type="text"
                      class="text-input"
                      bind:value={mcpName}
                      placeholder="e.g. filesystem"
                      required
                    />
                  </label>
                  <div class="field field-narrow">
                    <span class="field-label">Type</span>
                    <div class="pill-group">
                      <button
                        type="button"
                        class="seg-pill"
                        class:active={mcpTransport === "stdio"}
                        onclick={() => (mcpTransport = "stdio")}
                      >
                        stdio
                      </button>
                      <button
                        type="button"
                        class="seg-pill"
                        class:active={mcpTransport === "http"}
                        onclick={() => (mcpTransport = "http")}
                      >
                        http
                      </button>
                    </div>
                  </div>
                </div>

                <label class="field">
                  <span class="field-label">
                    {mcpTransport === "stdio" ? "Command" : "URL"}
                  </span>
                  <input
                    type="text"
                    class="text-input"
                    bind:value={mcpTarget}
                    placeholder={mcpTransport === "stdio"
                      ? "e.g. npx"
                      : "https://example.com/mcp"}
                    required
                  />
                </label>

                {#if mcpTransport === "stdio"}
                  <label class="field">
                    <span class="field-label">Args (optional)</span>
                    <input
                      type="text"
                      class="text-input"
                      bind:value={mcpArgs}
                      placeholder="Space-separated arguments"
                    />
                  </label>
                {/if}

                <div class="form-actions">
                  <button
                    type="button"
                    class="btn"
                    onclick={() => (mcpFormOpen = false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    class="btn btn-primary"
                    disabled={!mcpName.trim() || !mcpTarget.trim()}
                  >
                    Add
                  </button>
                </div>
              </form>
            {/if}
          </div>
        {/if}
      {:else if kind === "plugins"}
        {#if loading && !plugins}
          <div class="empty-note">Loading…</div>
        {:else if !plugins || plugins.length === 0}
          <div class="empty-note">No plugins installed</div>
        {:else}
          <div class="row-list">
            {#each plugins as plugin (plugin.name)}
              <div class="item-row">
                <div class="row-info">
                  <div class="row-title-line">
                    <span class="row-title">
                      {plugin.displayName || plugin.name}
                    </span>
                    {#if plugin.version}
                      <span class="meta-pill">{plugin.version}</span>
                    {/if}
                  </div>
                  {#if plugin.description}
                    <span class="row-sub" title={plugin.description}>
                      {plugin.description}
                    </span>
                  {/if}
                </div>
                {@render toggleSwitch(
                  plugin.enabled,
                  `Toggle ${plugin.displayName || plugin.name}`,
                  () => onTogglePlugin(plugin.name, !plugin.enabled)
                )}
              </div>
            {/each}
          </div>
        {/if}
      {:else if kind === "models"}
        <section class="section">
          <input
            type="text"
            class="text-input"
            use:focusOnMount
            bind:value={modelQuery}
            placeholder="Search models…"
            aria-label="Search models"
            onkeydown={handleModelSearchKey}
          />

          {#if !modelOption || modelOption.options.length === 0}
            <div class="empty-note">No models available</div>
          {:else if filteredModels.length === 0}
            <div class="empty-note">No matching models</div>
          {:else}
            {@const activeModelOpt = modelOption}
            <div class="model-list">
              {#each filteredModels as choice (choice.value)}
                {@const isCurrent = choice.value === activeModelOpt.currentValue}
                <button
                  type="button"
                  class="choice-row"
                  class:active={isCurrent}
                  onclick={() => onSetConfig(activeModelOpt.id, choice.value)}
                >
                  <span class="row-info">
                    <span class="row-title">{choice.name}</span>
                    {#if choice.description}
                      <span class="row-sub">{choice.description}</span>
                    {/if}
                  </span>
                  {#if isCurrent}
                    <svg
                      class="check-icon"
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                    >
                      <path
                        d="M3.5 8.5 6.5 11.5 12.5 5"
                        stroke="currentColor"
                        stroke-width="1.6"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  {/if}
                </button>
              {/each}
            </div>
          {/if}
        </section>

        {#if thoughtOption && thoughtOption.options.length > 0}
          {@const activeThoughtOpt = thoughtOption}
          <section class="section">
            <div class="section-head">
              <span class="section-label">Thinking level</span>
            </div>
            <div class="pill-group">
              {#each activeThoughtOpt.options as choice (choice.value)}
                <button
                  type="button"
                  class="seg-pill"
                  class:active={choice.value === activeThoughtOpt.currentValue}
                  onclick={() => onSetConfig(activeThoughtOpt.id, choice.value)}
                >
                  {choice.name}
                </button>
              {/each}
            </div>
          </section>
        {/if}
      {:else if kind === "usage"}
        {#if usage}
          {@const ctxPct =
            usage.size > 0
              ? Math.min(100, Math.round((usage.used / usage.size) * 100))
              : 0}
          <section class="section">
            <div class="section-head">
              <span class="section-label">Session context</span>
              {#if usage.costAmount !== undefined}
                <span class="section-meta">
                  {usage.costAmount.toFixed(4)} {usage.costCurrency || "USD"}
                </span>
              {/if}
            </div>
            <div class="usage-card">
              <div class="usage-meta">
                <span class="mono-text">
                  {usage.used.toLocaleString()} / {usage.size.toLocaleString()} tokens
                </span>
                <span class="pct-label">{ctxPct}%</span>
              </div>
              <div class="bar-track">
                <div
                  class="bar-fill"
                  class:is-warn={ctxPct >= 75 && ctxPct < 90}
                  class:is-danger={ctxPct >= 90}
                  style={`width: ${ctxPct}%`}
                ></div>
              </div>
            </div>
          </section>
        {/if}

        <section class="section">
          <div class="section-head">
            <span class="section-label">Account limits</span>
          </div>
          {#if loading && !usageGroups}
            <div class="empty-note">Loading…</div>
          {:else if !usageGroups || usageGroups.length === 0}
            <div class="empty-note">Account limits unavailable</div>
          {:else}
            <div class="quota-list">
              {#each usageGroups as group (group.name)}
                <div class="quota-group">
                  <div class="quota-group-title">{group.name}</div>
                  {#each group.buckets as bucket (bucket.id)}
                    {@const pct = clampPercent(bucket.remainingPercent)}
                    <div class="quota-bucket">
                      <div class="usage-meta">
                        <span class="quota-win">{windowLabel(bucket.window)}</span>
                        <span class="quota-right">
                          {#if bucket.resetTime}
                            <span class="quota-reset">
                              {formatResetIn(bucket.resetTime)}
                            </span>
                          {/if}
                          <span class="pct-label">{pct}%</span>
                        </span>
                      </div>
                      <div class="bar-track">
                        <div
                          class="bar-fill"
                          class:is-warn={pct > 15 && pct <= 40}
                          class:is-danger={pct <= 15}
                          style={`width: ${pct}%`}
                        ></div>
                      </div>
                      {#if bucket.description}
                        <span class="row-sub">{bucket.description}</span>
                      {/if}
                    </div>
                  {/each}
                </div>
              {/each}
            </div>
          {/if}
        </section>
      {:else if kind === "settings"}
        {#if loading && !settings}
          <div class="empty-note">Loading…</div>
        {:else if settings}
          {@const ext = settings.settings}
          <section class="section">
            <div class="section-head">
              <span class="section-label">Default mode</span>
            </div>
            <div class="pill-group">
              {#each DEFAULT_MODES as mode (mode.id)}
                <button
                  type="button"
                  class="seg-pill"
                  class:active={ext.defaultMode === mode.id}
                  class:is-bypass={mode.id === BYPASS_MODE_ID}
                  onclick={() => onUpdateSetting("defaultMode", mode.id)}
                >
                  {mode.label}
                </button>
              {/each}
            </div>
          </section>

          <section class="section">
            <div class="section-head">
              <span class="section-label">Message while agent is running</span>
            </div>
            <div class="pill-group">
              {#each QUEUE_BEHAVIORS as opt (opt.id)}
                <button
                  type="button"
                  class="seg-pill"
                  class:active={(ext.queueBehavior ?? "interrupt") === opt.id}
                  onclick={() => onUpdateSetting("queueBehavior", opt.id)}
                >
                  {opt.label}
                </button>
              {/each}
            </div>
          </section>

          <section class="section">
            <div class="row-list">
              <div class="item-row">
                <div class="row-info">
                  <span class="row-title">Notifications</span>
                  <span class="row-sub wrap">
                    Send a native notification on errors, agent replies, or manual approval requests
                  </span>
                </div>
                {@render toggleSwitch(
                  ext.notifications,
                  "Notifications",
                  () => onUpdateSetting("notifications", !ext.notifications)
                )}
              </div>

              <div class="item-row">
                <div class="row-info">
                  <span class="row-title">Mask sensitive data &amp; PII</span>
                  <span class="row-sub wrap">
                    Hide secrets (API keys, tokens, passwords) and personally identifiable info (cards, emails, phones, IDs)
                  </span>
                </div>
                {@render toggleSwitch(
                  ext.maskSensitiveData,
                  "Mask sensitive data and PII",
                  () =>
                    onUpdateSetting(
                      "maskSensitiveData",
                      !ext.maskSensitiveData
                    )
                )}
              </div>

              <div class="item-row">
                <div class="row-info">
                  <span class="row-title">Use proxy env</span>
                  {#if ext.proxyEnvPath}
                    <span class="row-sub mono-sub" title={ext.proxyEnvPath}>
                      {ext.proxyEnvPath}
                    </span>
                  {/if}
                </div>
                {@render toggleSwitch(ext.useProxy, "Use proxy env", () =>
                  onUpdateSetting("useProxy", !ext.useProxy)
                )}
              </div>

              <div class="item-row">
                <div class="row-info">
                  <span class="row-title">CLI binary</span>
                  <span
                    class="row-sub mono-sub"
                    title={ext.binaryPath || "Not configured"}
                  >
                    {ext.binaryPath || "Not configured"}
                  </span>
                </div>
              </div>
            </div>
          </section>
        {/if}
      {:else if kind === "remote"}
        {#if loading && !remote}
          <div class="empty-note">Checking remote control status…</div>
        {:else if remote}
          {@const status = remote}
          <section class="section">
            <div class="remote-card">
              <div class="remote-status-row">
                <div class="remote-status-main">
                  <span
                    class="remote-dot"
                    class:running={status.running}
                    aria-hidden="true"
                  ></span>
                  <span class="row-title">
                    {status.running ? "Running" : "Not running"}
                  </span>
                </div>
                {#if status.instanceName}
                  <span
                    class="meta-pill remote-instance"
                    title={status.instanceName}
                  >
                    Instance: {status.instanceName}
                  </span>
                {/if}
              </div>

              <p class="remote-desc">
                {#if status.running}
                  Open antigravity.google on your phone or browser, sign in with the same Google account, and pick this machine.
                {:else}
                  Start the background daemon to monitor and steer sessions from your phone or web browser.
                {/if}
              </p>

              <div class="remote-link-row" class:prominent={status.running}>
                <span class="mono-text remote-url" title={status.dashboardUrl}>
                  {status.dashboardUrl}
                </span>
                <div class="remote-link-actions">
                  <button
                    type="button"
                    class={status.running ? "btn btn-primary" : "btn"}
                    onclick={() => onOpenUrl(status.dashboardUrl)}
                  >
                    Open dashboard
                  </button>
                  <button
                    type="button"
                    class="btn"
                    onclick={() => copyRemoteUrl(status.dashboardUrl)}
                  >
                    {copiedUrl ? "Copied" : "Copy link"}
                  </button>
                </div>
              </div>
            </div>
          </section>

          {#if !status.running}
            <form class="remote-form" onsubmit={submitStartRemote}>
              <label class="field">
                <span class="field-label">Instance name</span>
                <input
                  type="text"
                  class="text-input"
                  bind:value={remoteName}
                  oninput={() => (remoteNameDirty = true)}
                  placeholder="e.g. Work laptop (optional)"
                />
              </label>

              <div class="item-row">
                <div class="row-info">
                  <span class="row-title">Stop when I log out</span>
                  <span class="row-sub">
                    Run for this login session only instead of starting at boot
                  </span>
                </div>
                {@render toggleSwitch(
                  remoteSessionOnly,
                  "Stop when I log out",
                  () => (remoteSessionOnly = !remoteSessionOnly)
                )}
              </div>

              <div class="remote-actions">
                {#if status.instanceName}
                  <button
                    type="button"
                    class="btn"
                    disabled={loading}
                    onclick={triggerStopRemote}
                  >
                    Stop
                  </button>
                {/if}
                <button
                  type="submit"
                  class="btn btn-primary"
                  disabled={loading}
                >
                  {loading && remoteAction === "start" ? "Starting…" : "Start remote control"}
                </button>
              </div>
            </form>
          {:else}
            <p class="remote-note">
              VS Code and Remote Control run in separate agy processes. If web or mobile shows an outdated chat after messaging here, restart the remote server to reload history from disk.
            </p>
            <div class="remote-actions">
              <button
                type="button"
                class="btn"
                disabled={loading}
                onclick={triggerRestartRemote}
              >
                {loading && remoteAction === "restart" ? "Restarting…" : "Restart remote server"}
              </button>
              <button
                type="button"
                class="btn btn-danger"
                disabled={loading}
                onclick={triggerStopRemote}
              >
                {loading && remoteAction === "stop" ? "Stopping…" : "Stop remote control"}
              </button>
            </div>
          {/if}

          {#if status.rawOutput}
            <details class="remote-details">
              <summary class="remote-details-summary">Details</summary>
              <pre class="remote-raw">{status.rawOutput}</pre>
            </details>
          {/if}
        {/if}
      {:else if kind === "artifact"}
        {#if loading && !artifacts}
          <div class="empty-note">Loading…</div>
        {:else if !artifacts || artifacts.items.length === 0}
          <div class="artifact-empty">
            <span class="row-title">No artifacts in this session yet</span>
            <span class="row-sub wrap">
              Plans, walkthroughs, and reports saved by the agent appear here.
            </span>
          </div>
        {:else}
          <div class="row-list">
            {#each artifacts.items as item (item.path)}
              {@const relTime = formatRelativeTime(item.mtimeMs)}
              {@const sizeLabel = formatSize(item.size)}
              <div class="artifact-row">
                <button
                  type="button"
                  class="artifact-main"
                  title={`Open ${item.name} in Markdown Preview`}
                  onclick={() => onOpenArtifact?.(item.path, "preview")}
                >
                  <span class="row-title">{item.title}</span>
                  {#if item.summary}
                    <span class="row-sub artifact-summary">{item.summary}</span>
                  {/if}
                  <span class="artifact-meta">
                    <span class="artifact-file" title={item.name}>
                      {item.name}
                    </span>
                    {#if relTime}
                      <span aria-hidden="true">·</span>
                      <span>{relTime}</span>
                    {/if}
                    {#if sizeLabel}
                      <span aria-hidden="true">·</span>
                      <span>{sizeLabel}</span>
                    {/if}
                  </span>
                </button>
                <button
                  type="button"
                  class="btn artifact-source-btn"
                  title={`Open ${item.name} as source`}
                  onclick={() => onOpenArtifact?.(item.path, "source")}
                >
                  Source
                </button>
              </div>
            {/each}
          </div>
        {/if}
      {:else if kind === "help"}
        <section class="section">
          <div class="section-head">
            <span class="section-label">Built-in panels</span>
          </div>
          <div class="row-list">
            {#each HELP_PANELS as panel (panel.name)}
              <button
                type="button"
                class="choice-row"
                onclick={() => onOpenBuiltin(panel.name)}
              >
                <span class="help-cmd-left">
                  <span class="mono-cmd">/{panel.name}</span>
                  <span class="row-sub">{panel.desc}</span>
                </span>
                <svg
                  class="chevron-icon"
                  width="12"
                  height="12"
                  viewBox="0 0 16 16"
                  fill="none"
                >
                  <path
                    d="M6 4 10 8l-4 4"
                    stroke="currentColor"
                    stroke-width="1.4"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </button>
            {/each}
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <span class="section-label">Shortcuts</span>
          </div>
          <div class="row-list">
            {#each SHORTCUTS as item (item.label)}
              <div class="item-row compact">
                <span class="row-title">{item.label}</span>
                <span class="kbd-group">
                  {#each item.keys as k (k)}
                    <kbd>{k}</kbd>
                  {/each}
                </span>
              </div>
            {/each}
          </div>
        </section>

        {#if commands.length > 0}
          <section class="section">
            <div class="section-head">
              <span class="section-label">
                Agent skills &amp; commands ({commands.length})
              </span>
            </div>
            <div class="row-list">
              {#each commands as cmd (cmd.name)}
                <div class="item-row compact">
                  <span class="mono-cmd">/{cmd.name}</span>
                  {#if cmd.description}
                    <span class="row-sub align-right" title={cmd.description}>
                      {cmd.description}
                    </span>
                  {/if}
                </div>
              {/each}
            </div>
          </section>
        {/if}
      {/if}
    </div>

    {#if hasFooter}
      <footer class="modal-foot">
        <div class="foot-left">
          {#if kind === "permissions" && permissions?.settingsPath}
            <button
              type="button"
              class="ghost-btn"
              onclick={() => onOpenFile(permissions.settingsPath)}
            >
              Open settings.json
            </button>
          {:else if kind === "mcp" && mcp?.configPath}
            <button
              type="button"
              class="ghost-btn"
              onclick={() => onOpenFile(mcp.configPath)}
            >
              Open mcp_config.json
            </button>
          {:else if kind === "settings" && settings}
            {#if settings.settingsPath}
              <button
                type="button"
                class="ghost-btn"
                onclick={() => onOpenFile(settings.settingsPath)}
              >
                Open settings.json
              </button>
            {/if}
            {#if settings.mcpConfigPath}
              <button
                type="button"
                class="ghost-btn"
                onclick={() => onOpenFile(settings.mcpConfigPath)}
              >
                Open mcp_config.json
              </button>
            {/if}
            <button
              type="button"
              class="ghost-btn"
              onclick={onOpenVsCodeSettings}
            >
              Open VS Code settings
            </button>
          {/if}
        </div>

        {#if kind === "mcp" || kind === "plugins"}
          <button type="button" class="btn" onclick={onRestartServer}>
            Restart ACP
          </button>
        {/if}
      </footer>
    {/if}
  </div>
</div>

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 14px;
    background: rgba(0, 0, 0, 0.42);
  }

  .backdrop-hit {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    cursor: default;
  }

  .backdrop-hit:focus-visible {
    outline: none;
  }

  .modal-card {
    position: relative;
    z-index: 1;
    width: min(560px, calc(100vw - 28px));
    max-height: min(540px, calc(100vh - 48px));
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--agy-menu-bg);
    border: 1px solid var(--agy-border-strong);
    border-radius: var(--agy-r-lg);
    box-shadow: 0 14px 40px rgba(0, 0, 0, 0.34), 0 2px 8px rgba(0, 0, 0, 0.16);
  }

  .modal-card:focus {
    outline: none;
  }

  .modal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 10px 10px 14px;
    border-bottom: 1px solid var(--agy-border);
    flex-shrink: 0;
  }

  .modal-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--agy-fg);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .modal-head-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .spinning svg {
    animation: modal-spin 0.9s linear infinite;
  }

  @keyframes modal-spin {
    to {
      transform: rotate(360deg);
    }
  }

  .modal-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .modal-error {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    padding: 7px 10px;
    border-radius: var(--agy-r-md);
    border: 1px solid color-mix(in srgb, var(--agy-danger) 35%, transparent);
    background: color-mix(in srgb, var(--agy-danger) 8%, transparent);
    color: var(--agy-danger);
    font-size: 12px;
    word-break: break-word;
  }

  .modal-error-text {
    flex: 1 1 180px;
    min-width: 0;
  }

  .modal-error-btn {
    flex-shrink: 0;
    height: 24px;
    padding: 0 8px;
    font-size: 11.5px;
  }

  .modal-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 6px;
    padding: 8px 14px;
    border-top: 1px solid var(--agy-border);
    background: var(--agy-surface-1);
    flex-shrink: 0;
  }

  .foot-left {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    min-width: 0;
  }

  .section {
    display: flex;
    flex-direction: column;
    gap: 7px;
    min-width: 0;
  }

  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .section-label {
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--agy-fg-subtle);
  }

  .section-meta {
    font-size: 11px;
    color: var(--agy-fg-subtle);
  }

  .pill-group {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .seg-pill {
    height: var(--agy-ctrl-h);
    padding: 0 10px;
    border-radius: var(--agy-r-md);
    border: 1px solid var(--agy-border);
    background: var(--agy-surface-1);
    color: var(--agy-fg-muted);
    font-size: 12px;
    font-weight: 450;
    transition: background 110ms ease, border-color 110ms ease, color 110ms ease;
  }

  .seg-pill:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .seg-pill.active {
    background: var(--agy-accent);
    border-color: transparent;
    color: var(--agy-accent-fg);
  }

  .seg-pill.is-bypass {
    color: var(--agy-warn);
    border-color: color-mix(in srgb, var(--agy-warn) 34%, transparent);
  }

  .seg-pill.is-bypass:hover {
    background: color-mix(in srgb, var(--agy-warn) 14%, transparent);
    border-color: color-mix(in srgb, var(--agy-warn) 48%, transparent);
    color: var(--agy-warn);
  }

  .seg-pill.is-bypass.active {
    background: color-mix(in srgb, var(--agy-warn) 22%, transparent);
    border-color: color-mix(in srgb, var(--agy-warn) 56%, transparent);
    color: var(--agy-warn);
  }

  .tab-bar {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
  }

  .tab-btn {
    height: 24px;
    padding: 0 9px;
    border-radius: var(--agy-r-md);
    font-size: 12px;
    color: var(--agy-fg-muted);
    background: transparent;
    border: 1px solid transparent;
    transition: background 110ms ease, color 110ms ease, border-color 110ms ease;
  }

  .tab-btn:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .tab-btn.active {
    background: var(--agy-surface-2);
    border-color: var(--agy-border-strong);
    color: var(--agy-fg);
    font-weight: 500;
  }

  .inline-form {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .text-input {
    width: 100%;
    min-width: 0;
    height: var(--agy-ctrl-h);
    padding: 0 8px;
    border-radius: var(--agy-r-md);
    border: 1px solid var(--agy-border);
    background: var(--agy-surface-1);
    color: var(--agy-fg);
    font-size: 12px;
    transition: border-color 120ms ease;
  }

  .text-input::placeholder {
    color: var(--agy-fg-subtle);
  }

  .text-input:focus {
    outline: none;
    border-color: var(--agy-border-focus);
  }

  .row-list,
  .model-list,
  .quota-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .model-list {
    max-height: 240px;
    overflow-y: auto;
  }

  .item-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 10px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
    min-width: 0;
  }

  .item-row.compact {
    padding: 5px 8px;
    gap: 8px;
  }

  .choice-row {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 10px;
    border-radius: var(--agy-r-md);
    border: 1px solid var(--agy-border);
    background: var(--agy-surface-1);
    text-align: left;
    min-width: 0;
    transition: background 100ms ease, border-color 100ms ease;
  }

  .choice-row:hover {
    background: var(--agy-surface-hover);
    border-color: var(--agy-border-strong);
  }

  .choice-row.active {
    background: var(--agy-surface-2);
    border-color: var(--agy-border-strong);
  }

  .row-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }

  .row-title-line {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .row-title {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--agy-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .row-sub {
    font-size: 11.5px;
    color: var(--agy-fg-subtle);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .row-sub.wrap {
    white-space: normal;
    line-height: 1.35;
  }

  .row-sub.align-right {
    text-align: right;
    flex: 1;
    min-width: 0;
  }

  .mono-sub {
    font-family: var(--agy-mono);
    font-size: 11px;
  }

  .mono-text {
    font-family: var(--agy-mono);
    font-size: 11.5px;
    color: var(--agy-fg);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .mono-cmd {
    font-family: var(--agy-mono);
    font-size: 12px;
    font-weight: 500;
    color: var(--agy-fg);
    flex-shrink: 0;
  }

  .meta-pill {
    display: inline-flex;
    align-items: center;
    padding: 0 5px;
    height: 17px;
    border-radius: var(--agy-r-sm);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    font-family: var(--agy-mono);
    font-size: 10.5px;
    color: var(--agy-fg-muted);
    flex-shrink: 0;
  }

  .row-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .remove-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: var(--agy-r-sm);
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
    transition: background 100ms ease, color 100ms ease;
  }

  .remove-btn:hover {
    background: color-mix(in srgb, var(--agy-danger) 12%, transparent);
    color: var(--agy-danger);
  }

  .toggle {
    width: 30px;
    height: 17px;
    padding: 2px;
    border-radius: 999px;
    border: 1px solid var(--agy-border-strong);
    background: var(--agy-surface-2);
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    transition: background 140ms ease, border-color 140ms ease;
  }

  .toggle.on {
    background: var(--agy-accent);
    border-color: transparent;
  }

  .toggle-knob {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: var(--agy-fg-muted);
    transition: transform 140ms ease, background 140ms ease;
  }

  .toggle.on .toggle-knob {
    transform: translateX(13px);
    background: var(--agy-accent-fg);
  }

  .ghost-btn {
    display: inline-flex;
    align-items: center;
    height: 24px;
    padding: 0 8px;
    border-radius: var(--agy-r-md);
    font-size: 11.5px;
    color: var(--agy-fg-muted);
    transition: background 110ms ease, color 110ms ease;
  }

  .ghost-btn:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .add-block {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
  }

  .mcp-form {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
  }

  .form-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
    min-width: 120px;
  }

  .field-narrow {
    flex: 0 0 auto;
    min-width: 0;
  }

  .field-label {
    font-size: 11px;
    color: var(--agy-fg-muted);
  }

  .form-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }

  .check-icon {
    color: var(--agy-link);
    flex-shrink: 0;
  }

  .chevron-icon {
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .usage-card,
  .quota-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 10px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
  }

  .quota-group-title {
    font-size: 12px;
    font-weight: 500;
    color: var(--agy-fg);
  }

  .quota-bucket {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .usage-meta {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    font-size: 11.5px;
    min-width: 0;
  }

  .quota-win {
    color: var(--agy-fg-muted);
  }

  .quota-right {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    flex-shrink: 0;
  }

  .quota-reset {
    font-size: 11px;
    color: var(--agy-fg-subtle);
  }

  .pct-label {
    font-family: var(--agy-mono);
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
    color: var(--agy-fg);
    flex-shrink: 0;
  }

  .bar-track {
    width: 100%;
    height: 4px;
    border-radius: 99px;
    background: var(--agy-surface-2);
    overflow: hidden;
  }

  .bar-fill {
    height: 100%;
    border-radius: 99px;
    background: color-mix(in srgb, var(--vscode-button-background, #0e639c) 85%, var(--agy-fg));
    transition: width 180ms ease;
  }

  .bar-fill.is-warn {
    background: var(--vscode-charts-yellow, #cca700);
  }

  .bar-fill.is-danger {
    background: var(--agy-danger);
  }

  .help-cmd-left {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }

  .kbd-group {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
  }

  .kbd-group kbd {
    display: inline-block;
    padding: 1px 5px;
    border-radius: var(--agy-r-sm);
    border: 1px solid var(--agy-border);
    background: var(--agy-surface-2);
    font-family: var(--agy-mono);
    font-size: 11px;
    line-height: 1.3;
    color: var(--agy-fg-muted);
  }

  .empty-note {
    padding: 10px 4px;
    font-size: 12px;
    color: var(--agy-fg-subtle);
    text-align: center;
  }

  .remote-card,
  .remote-form {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 10px 12px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
    min-width: 0;
  }

  .remote-status-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 6px 10px;
    min-width: 0;
  }

  .remote-status-main {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }

  .remote-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .remote-dot.running {
    background: var(--agy-success);
  }

  .remote-instance {
    display: inline-block;
    max-width: 100%;
    line-height: 15px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .remote-desc {
    font-size: 12px;
    line-height: 1.45;
    color: var(--agy-fg-muted);
  }

  .remote-link-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    padding: 7px 9px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    min-width: 0;
  }

  .remote-link-row.prominent {
    border-color: var(--agy-border-strong);
  }

  .remote-url {
    flex: 1 1 160px;
    color: var(--agy-fg-muted);
  }

  .remote-link-row.prominent .remote-url {
    color: var(--agy-fg);
  }

  .remote-link-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    flex-shrink: 0;
  }

  .remote-form .item-row {
    background: var(--agy-surface-2);
  }

  .remote-form .row-sub {
    white-space: normal;
    line-height: 1.35;
  }

  .remote-note {
    margin: 0;
    padding: 8px 10px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
    font-size: 11.5px;
    line-height: 1.45;
    color: var(--agy-fg-muted);
  }

  .remote-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 6px;
  }

  .remote-details {
    border: 1px solid var(--agy-border);
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-1);
    min-width: 0;
  }

  .remote-details-summary {
    padding: 6px 10px;
    font-size: 11.5px;
    color: var(--agy-fg-muted);
    cursor: pointer;
    user-select: none;
  }

  .remote-details-summary:hover {
    color: var(--agy-fg);
  }

  .remote-raw {
    margin: 0;
    padding: 0 10px 8px;
    font-family: var(--agy-mono);
    font-size: 11px;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--agy-fg-muted);
  }

  .artifact-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: 18px 12px;
    text-align: center;
  }

  .artifact-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding-right: 10px;
    border-radius: var(--agy-r-md);
    border: 1px solid var(--agy-border);
    background: var(--agy-surface-1);
    min-width: 0;
  }

  .artifact-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 8px 8px 8px 10px;
    border-radius: var(--agy-r-md);
    text-align: left;
    transition: background 100ms ease;
  }

  .artifact-main:hover {
    background: var(--agy-surface-hover);
  }

  .artifact-file {
    font-family: var(--agy-mono);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .artifact-summary {
    color: var(--agy-fg-muted);
    white-space: normal;
    line-height: 1.35;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .artifact-meta {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    color: var(--agy-fg-subtle);
    min-width: 0;
  }

  .artifact-meta > span:not(.artifact-file) {
    flex-shrink: 0;
    white-space: nowrap;
  }

  .artifact-source-btn {
    flex-shrink: 0;
  }
</style>
