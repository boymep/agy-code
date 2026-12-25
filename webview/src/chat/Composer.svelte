<script lang="ts">
  import { tick } from "svelte";
  import { BYPASS_MODE_ID } from "../../../src/permissions";
  import type {
    Attachment,
    ConfigOption,
    ModeOption,
    SelectionContext,
    SlashCommand,
    Usage,
  } from "../../../src/types";
  import { readFilesAsAttachments } from "./drop";
  import {
    handleListEnter,
    handleListTab,
    type ListEditResult,
  } from "./lists";
  import { filterSlashCommands } from "./slash";

  interface ComposerMenuRequest {
    x: number;
    y: number;
    hasSelection: boolean;
    cut: () => void;
    copy: () => void;
    paste: () => void;
    selectAll: () => void;
  }

  interface Props {
    running: boolean;
    hasPendingCard?: boolean;
    configOptions: ConfigOption[];
    modes: ModeOption[];
    currentModeId: string;
    commands: SlashCommand[];
    usage?: Usage;
    selection?: SelectionContext;
    attachments: Attachment[];
    focusTick: number;
    draft?: string;
    onSend: (text: string) => void;
    onCancel: () => void;
    onPickFiles: () => void;
    onPickImages: () => void;
    onAddAttachments: (items: Attachment[]) => void;
    onRemoveAttachment: (id: string) => void;
    onDismissSelection: () => void;
    onOpenFile: (path: string, line?: number) => void;
    onSetConfig: (configId: string, value: string) => void;
    onSetMode: (modeId: string) => void;
    onBuiltinCommand: (name: string) => void;
    onCopy: (text: string) => void;
    onRequestPaste: (insert: (text: string) => void) => void;
    onContextMenu: (menu: ComposerMenuRequest) => void;
  }

  interface MenuCommand extends SlashCommand {
    builtin?: "panel" | "action";
    aliases?: string[];
  }

  const MODE_CYCLE_ORDER = ["default", "accept-edits", "auto", "plan"];
  const BUILTIN_REGEX =
    /^\/(artifacts?|permissions|mcp|plugins?|models?|usage|quota|settings|config|remote(?:-control)?|help|new|clear|login|auth)$/i;
  const DIVIDER_LINE_RE = /(?:^|\n)---(?=\n|$)/;

  function hasDividerLine(text: string): boolean {
    return DIVIDER_LINE_RE.test(text);
  }

  const BUILTIN_COMMANDS: MenuCommand[] = [
    {
      name: "artifact",
      description: "Browse and open session markdown artifacts",
      builtin: "panel",
      aliases: ["artifacts"],
    },
    {
      name: "permissions",
      description: "Manage session mode and allow/ask/deny rules",
      builtin: "panel",
    },
    {
      name: "mcp",
      description: "View, toggle, add, or remove MCP servers",
      builtin: "panel",
    },
    {
      name: "plugins",
      description: "View and toggle installed plugins",
      builtin: "panel",
      aliases: ["plugin"],
    },
    {
      name: "models",
      description: "Search and switch model and thinking level",
      builtin: "panel",
      aliases: ["model"],
    },
    {
      name: "usage",
      description: "Context window and 5h/weekly quota limits",
      builtin: "panel",
      aliases: ["quota"],
    },
    {
      name: "settings",
      description: "Extension settings and config files",
      builtin: "panel",
      aliases: ["config"],
    },
    {
      name: "remote",
      description: "Connect this machine to mobile and web remote control",
      builtin: "panel",
      aliases: ["remote-control"],
    },
    {
      name: "help",
      description: "Shortcuts and available slash commands",
      builtin: "panel",
    },
    {
      name: "new",
      description: "Start a new session immediately",
      builtin: "action",
      aliases: ["clear"],
    },
    {
      name: "login",
      description: "Sign in to Antigravity in browser",
      builtin: "action",
      aliases: ["auth"],
    },
  ];

  let {
    running,
    hasPendingCard = false,
    configOptions,
    modes,
    currentModeId,
    commands,
    usage,
    selection,
    attachments,
    focusTick,
    draft = $bindable(""),
    onSend,
    onCancel,
    onPickFiles,
    onPickImages,
    onAddAttachments,
    onRemoveAttachment,
    onDismissSelection,
    onOpenFile,
    onSetConfig,
    onSetMode,
    onBuiltinCommand,
    onCopy,
    onRequestPaste,
    onContextMenu,
  }: Props = $props();

  let textareaEl = $state<HTMLTextAreaElement | null>(null);
  let mirrorEl = $state<HTMLDivElement | null>(null);
  let rootEl = $state<HTMLDivElement | null>(null);
  let openMenu = $state<"attach" | "config" | "mode" | null>(null);
  let slashForceOpen = $state(false);
  let slashIndex = $state(0);

  const hasDivider = $derived(hasDividerLine(draft));
  const draftLines = $derived(hasDivider ? draft.split("\n") : []);

  const slashQuery = $derived.by(() => {
    const match = draft.match(/^\/([^\s]*)$/);
    if (match) {
      return match[1].toLowerCase();
    }
    return slashForceOpen ? "" : null;
  });

  const allCommands = $derived.by((): MenuCommand[] => {
    const seen = new Set(BUILTIN_COMMANDS.map((c) => c.name.toLowerCase()));
    const extra = commands.filter((c) => !seen.has(c.name.toLowerCase()));
    return [...BUILTIN_COMMANDS, ...extra];
  });

  const slashOpen = $derived(slashForceOpen || /^\/[^\s]*$/.test(draft));

  const filteredCommands = $derived.by(() => {
    if (!slashOpen) {
      return [];
    }
    return filterSlashCommands(allCommands, slashQuery ?? "");
  });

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

  const orderedConfigOptions = $derived.by(() => {
    const list: ConfigOption[] = [];
    if (modelOption) {
      list.push(modelOption);
    }
    if (thoughtOption && thoughtOption.id !== modelOption?.id) {
      list.push(thoughtOption);
    }
    for (const opt of configOptions) {
      if (opt.id !== modelOption?.id && opt.id !== thoughtOption?.id) {
        list.push(opt);
      }
    }
    return list;
  });

  const modelLabel = $derived.by(() => {
    const target = modelOption ?? (!thoughtOption ? configOptions[0] : undefined);
    if (!target) {
      return "";
    }
    const choice = target.options.find((c) => c.value === target.currentValue);
    return choice?.name || target.currentValue || target.name;
  });

  const thoughtLabel = $derived.by(() => {
    if (!thoughtOption) {
      return "";
    }
    const choice = thoughtOption.options.find(
      (c) => c.value === thoughtOption.currentValue
    );
    return choice?.name || thoughtOption.currentValue || "";
  });

  const currentMode = $derived(
    modes.find((m) => m.id === currentModeId) ?? modes[0]
  );

  const isBypassMode = $derived(currentModeId === BYPASS_MODE_ID);

  const canSend = $derived(draft.trim().length > 0 || attachments.length > 0);

  function syncMirror(): void {
    if (!textareaEl || !mirrorEl) {
      return;
    }
    mirrorEl.style.width = `${textareaEl.clientWidth}px`;
    mirrorEl.scrollTop = textareaEl.scrollTop;
    mirrorEl.scrollLeft = textareaEl.scrollLeft;
  }

  function resizeTextarea(): void {
    if (!textareaEl) {
      return;
    }
    textareaEl.style.height = "auto";
    textareaEl.style.height = `${Math.min(textareaEl.scrollHeight, 180)}px`;
    syncMirror();
  }

  $effect(() => {
    draft;
    resizeTextarea();
  });

  $effect(() => {
    if (!hasDivider || !textareaEl || !mirrorEl) {
      return;
    }
    syncMirror();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => syncMirror());
    observer.observe(textareaEl);
    return () => observer.disconnect();
  });

  $effect(() => {
    if (focusTick > 0) {
      textareaEl?.focus();
    }
  });

  $effect(() => {
    slashQuery;
    slashIndex = 0;
  });

  $effect(() => {
    if (slashIndex >= filteredCommands.length) {
      slashIndex = 0;
    }
  });

  $effect(() => {
    function handleWindowClick(event: MouseEvent): void {
      if (!rootEl?.contains(event.target as Node)) {
        openMenu = null;
        slashForceOpen = false;
      }
    }
    window.addEventListener("click", handleWindowClick);
    return () => window.removeEventListener("click", handleWindowClick);
  });

  function formatBytes(size?: number): string {
    if (!size) {
      return "";
    }
    if (size < 1024) {
      return `${size} B`;
    }
    if (size < 1024 * 1024) {
      return `${(size / 1024).toFixed(1)} KB`;
    }
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatCompact(n: number): string {
    if (n >= 1_000_000) {
      const m = n / 1_000_000;
      return `${m % 1 === 0 ? m.toFixed(0) : m.toFixed(1)}M`;
    }
    if (n >= 1_000) {
      const k = n / 1_000;
      return `${k >= 100 || k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}K`;
    }
    return `${n}`;
  }

  function usageTitle(u: Usage): string {
    const base = `${u.used.toLocaleString()} / ${u.size.toLocaleString()} tokens`;
    if (u.costAmount !== undefined) {
      const cur = u.costCurrency || "USD";
      return `${base} (${u.costAmount.toFixed(4)} ${cur})`;
    }
    return base;
  }

  function selectCommand(cmd: MenuCommand): void {
    slashForceOpen = false;
    openMenu = null;
    if (cmd.builtin) {
      draft = "";
      onBuiltinCommand(cmd.name);
      return;
    }
    draft = `/${cmd.name} `;
    textareaEl?.focus();
  }

  function cycleMode(): void {
    if (!modes.length) {
      return;
    }
    const ordered = [...modes].sort((a, b) => {
      const ia = MODE_CYCLE_ORDER.indexOf(a.id);
      const ib = MODE_CYCLE_ORDER.indexOf(b.id);
      const ra = ia === -1 ? MODE_CYCLE_ORDER.length : ia;
      const rb = ib === -1 ? MODE_CYCLE_ORDER.length : ib;
      return ra - rb;
    });
    const idx = ordered.findIndex((m) => m.id === currentModeId);
    const next = ordered[(idx + 1) % ordered.length];
    if (next) {
      onSetMode(next.id);
    }
  }

  function submit(): void {
    if (!canSend) {
      return;
    }
    const payload = draft.trim();
    draft = "";
    slashForceOpen = false;
    openMenu = null;
    if (attachments.length === 0) {
      const match = payload.match(BUILTIN_REGEX);
      if (match) {
        onBuiltinCommand(match[1].toLowerCase());
        return;
      }
    }
    onSend(payload);
  }

  function applyListEdit(next: ListEditResult): void {
    draft = next.value;
    void tick().then(() => {
      if (!textareaEl) {
        return;
      }
      textareaEl.setSelectionRange(next.caret, next.caret);
      resizeTextarea();
      if (next.caret === next.value.length) {
        textareaEl.scrollTop = textareaEl.scrollHeight;
        syncMirror();
      }
    });
  }

  function deleteRange(start: number, end: number): void {
    if (!textareaEl || start === end) {
      return;
    }
    textareaEl.focus();
    textareaEl.setSelectionRange(start, end);
    const before = textareaEl.value;
    const ok =
      typeof document.execCommand === "function" &&
      document.execCommand("delete");
    if (ok && textareaEl.value !== before) {
      draft = textareaEl.value;
      resizeTextarea();
      return;
    }
    draft = before.slice(0, start) + before.slice(end);
    void tick().then(() => {
      if (!textareaEl) {
        return;
      }
      textareaEl.focus();
      textareaEl.setSelectionRange(start, start);
      resizeTextarea();
    });
  }

  function cutRange(start: number, end: number): void {
    if (!textareaEl || start === end) {
      return;
    }
    const value = textareaEl.value;
    onCopy(value.slice(start, end));
    draft = value.slice(0, start) + value.slice(end);
    void tick().then(() => {
      if (!textareaEl) {
        return;
      }
      textareaEl.focus();
      textareaEl.setSelectionRange(start, start);
      resizeTextarea();
    });
  }

  function insertRange(start: number, end: number, text: string): void {
    if (!textareaEl) {
      return;
    }
    const normalized = text.replace(/\r\n?/g, "\n");
    if (!normalized) {
      textareaEl.focus();
      return;
    }
    const value = textareaEl.value;
    const safeStart = Math.min(start, value.length);
    const safeEnd = Math.min(end, value.length);
    const caret = safeStart + normalized.length;
    draft = value.slice(0, safeStart) + normalized + value.slice(safeEnd);
    void tick().then(() => {
      if (!textareaEl) {
        return;
      }
      textareaEl.focus();
      textareaEl.setSelectionRange(caret, caret);
      resizeTextarea();
    });
  }

  function handleTextareaContextMenu(event: MouseEvent): void {
    if (!textareaEl) {
      return;
    }
    event.preventDefault();
    const start = textareaEl.selectionStart;
    const end = textareaEl.selectionEnd;
    const selected = textareaEl.value.slice(start, end);
    onContextMenu({
      x: event.clientX,
      y: event.clientY,
      hasSelection: end > start,
      cut: () => cutRange(start, end),
      copy: () => {
        if (selected) {
          onCopy(selected);
        }
        textareaEl?.focus();
      },
      paste: () => {
        onRequestPaste((text) => insertRange(start, end, text));
      },
      selectAll: () => {
        if (!textareaEl) {
          return;
        }
        textareaEl.focus();
        textareaEl.select();
      },
    });
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (event.isComposing) {
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      textareaEl
    ) {
      if (
        event.code === "KeyX" &&
        textareaEl.selectionStart !== textareaEl.selectionEnd
      ) {
        event.preventDefault();
        cutRange(textareaEl.selectionStart, textareaEl.selectionEnd);
        return;
      }
      if (
        event.code === "KeyC" &&
        textareaEl.selectionStart !== textareaEl.selectionEnd
      ) {
        event.preventDefault();
        onCopy(
          textareaEl.value.slice(
            textareaEl.selectionStart,
            textareaEl.selectionEnd
          )
        );
        return;
      }
    }
    if (slashOpen && filteredCommands.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        slashIndex = (slashIndex + 1) % filteredCommands.length;
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        slashIndex =
          (slashIndex - 1 + filteredCommands.length) % filteredCommands.length;
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        selectCommand(filteredCommands[slashIndex]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        slashForceOpen = false;
        if (draft === "/") {
          draft = "";
        }
        return;
      }
    }

    if (event.key === "Tab" && event.shiftKey) {
      event.preventDefault();
      cycleMode();
      return;
    }

    if (
      event.key === "Backspace" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      textareaEl &&
      textareaEl.selectionStart === textareaEl.selectionEnd &&
      textareaEl.selectionStart > 0
    ) {
      const value = textareaEl.value;
      const caret = textareaEl.selectionStart;
      const lineStart = value.lastIndexOf("\n", caret - 1) + 1;
      const nextNewline = value.indexOf("\n", caret);
      const lineEnd = nextNewline === -1 ? value.length : nextNewline;
      if (caret === lineEnd && value.slice(lineStart, lineEnd) === "---") {
        event.preventDefault();
        deleteRange(lineStart, lineEnd);
        return;
      }
    }

    if (event.key === "Enter" && event.shiftKey && textareaEl) {
      const next = handleListEnter(
        textareaEl.value,
        textareaEl.selectionStart,
        textareaEl.selectionEnd
      );
      if (next) {
        event.preventDefault();
        applyListEdit(next);
        return;
      }
    }

    if (event.key === "Tab" && !event.shiftKey && textareaEl) {
      const next = handleListTab(
        textareaEl.value,
        textareaEl.selectionStart,
        textareaEl.selectionEnd
      );
      if (next) {
        event.preventDefault();
        applyListEdit(next);
        return;
      }
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
      return;
    }

    if (event.key === "Escape") {
      if (openMenu) {
        event.preventDefault();
        openMenu = null;
        return;
      }
      if (hasPendingCard) {
        return;
      }
      if (running) {
        event.preventDefault();
        onCancel();
        return;
      }
      textareaEl?.blur();
    }
  }

  async function ingestFiles(files: File[]): Promise<void> {
    const items = await readFilesAsAttachments(files);
    if (items.length > 0) {
      onAddAttachments(items);
    }
  }

  function handlePaste(event: ClipboardEvent): void {
    const items = event.clipboardData?.items;
    if (!items) {
      return;
    }
    const images: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          const ext = item.type.split("/")[1] || "png";
          const named = file.name
            ? file
            : new File([file], `pasted-image.${ext}`, { type: item.type });
          images.push(named);
        }
      }
    }
    if (images.length > 0) {
      event.preventDefault();
      void ingestFiles(images);
    }
  }

  function toggleMenu(name: "attach" | "config" | "mode"): void {
    slashForceOpen = false;
    openMenu = openMenu === name ? null : name;
  }

  function toggleSlash(): void {
    openMenu = null;
    if (slashOpen) {
      slashForceOpen = false;
      if (draft === "/") {
        draft = "";
      }
      return;
    }
    slashForceOpen = true;
    slashIndex = 0;
    if (!draft) {
      draft = "/";
    }
    textareaEl?.focus();
  }
</script>

<div
  class="composer-wrap"
  bind:this={rootEl}
  role="region"
  aria-label="Message composer"
>
  {#if slashOpen && filteredCommands.length > 0}
    <div class="slash-menu popover" role="listbox" aria-label="Slash commands">
      {#each filteredCommands as cmd, idx (cmd.name)}
        <button
          type="button"
          class="popover-item"
          class:selected={idx === slashIndex}
          role="option"
          aria-selected={idx === slashIndex}
          onclick={() => selectCommand(cmd)}
          onmouseenter={() => (slashIndex = idx)}
        >
          <span class="slash-cmd">
            <span class="slash-name">/{cmd.name}</span>
            {#if cmd.builtin}
              <span class="slash-badge">{cmd.builtin}</span>
            {/if}
            {#if cmd.inputHint}
              <span class="slash-hint">{cmd.inputHint}</span>
            {/if}
          </span>
          {#if cmd.description}
            <span class="popover-item-desc slash-desc">{cmd.description}</span>
          {/if}
        </button>
      {/each}
    </div>
  {/if}

  <div class="composer-box">
    {#if attachments.length > 0}
      <div class="att-strip">
        {#each attachments as att (att.id)}
          <div class="att-pill" class:att-pill-img={att.kind === "image"}>
            {#if att.kind === "image" && att.content}
              <img
                class="att-preview"
                src={`data:${att.mimeType};base64,${att.content}`}
                alt={att.name}
              />
            {:else}
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                <path
                  d="M4 2.5h5l3 3v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"
                  stroke="currentColor"
                  stroke-width="1.3"
                />
                <path d="M9 2.5v3h3" stroke="currentColor" stroke-width="1.3" />
              </svg>
            {/if}
            <span class="att-label" title={att.name}>{att.name}</span>
            {#if att.size && att.kind === "file"}
              <span class="att-bytes">{formatBytes(att.size)}</span>
            {/if}
            <button
              type="button"
              class="att-remove"
              aria-label={`Remove ${att.name}`}
              onclick={() => onRemoveAttachment(att.id)}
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

    <div class="composer-input-wrap">
      {#if hasDivider}
        <div class="composer-mirror" aria-hidden="true" bind:this={mirrorEl}>
          {#each draftLines as line, idx (idx)}
            {#if line === "---"}
              <div class="mirror-line mirror-divider">---</div>
            {:else}
              <div class="mirror-line">{line || "\u200b"}</div>
            {/if}
          {/each}
        </div>
      {/if}
      <textarea
        bind:this={textareaEl}
        bind:value={draft}
        class:has-divider={hasDivider}
        rows="1"
        placeholder="Ask Agy Code..."
        oninput={syncMirror}
        onscroll={syncMirror}
        onkeydown={handleKeyDown}
        onpaste={handlePaste}
        oncontextmenu={handleTextareaContextMenu}
      ></textarea>
    </div>

    <div class="toolbar">
      <div class="toolbar-left">
        <div class="menu-anchor">
          <button
            type="button"
            class="icon-btn"
            class:active={openMenu === "attach"}
            title="Attach files or images"
            aria-label="Attach"
            onclick={() => toggleMenu("attach")}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path
                d="M8 3.2v9.6M3.2 8h9.6"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
              />
            </svg>
          </button>
          {#if openMenu === "attach"}
            <div class="popover menu-above">
              <button
                type="button"
                class="popover-item"
                onclick={() => {
                  openMenu = null;
                  onPickFiles();
                }}
              >
                <span class="popover-item-left">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                    <path
                      d="M4 2.5h5l3 3v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"
                      stroke="currentColor"
                      stroke-width="1.4"
                      stroke-linejoin="round"
                    />
                    <path
                      d="M9 2.5v3h3"
                      stroke="currentColor"
                      stroke-width="1.4"
                      stroke-linejoin="round"
                    />
                  </svg>
                  <span>Attach files...</span>
                </span>
              </button>
              <button
                type="button"
                class="popover-item"
                onclick={() => {
                  openMenu = null;
                  onPickImages();
                }}
              >
                <span class="popover-item-left">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                    <rect
                      x="2.2"
                      y="3"
                      width="11.6"
                      height="10"
                      rx="1.5"
                      stroke="currentColor"
                      stroke-width="1.4"
                    />
                    <circle cx="5.8" cy="6.4" r="1.1" fill="currentColor" />
                    <path
                      d="M3 11.5 6.4 8.2 9 10.6 11 8.8 13.4 11.5"
                      stroke="currentColor"
                      stroke-width="1.3"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                  <span>Attach image...</span>
                </span>
              </button>
            </div>
          {/if}
        </div>

        <button
          type="button"
          class="icon-btn"
          class:active={slashOpen}
          title="Slash commands"
          aria-label="Slash commands"
          onclick={toggleSlash}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
            <rect
              x="2"
              y="2"
              width="12"
              height="12"
              rx="2.5"
              stroke="currentColor"
              stroke-width="1.5"
            />
            <path
              d="M9.6 4.8 6.4 11.2"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
            />
          </svg>
        </button>

        {#if orderedConfigOptions.length > 0}
          <div class="menu-anchor">
            <button
              type="button"
              class="model-pill"
              class:active={openMenu === "config"}
              onclick={() => toggleMenu("config")}
            >
              {#if modelLabel}
                <span class="model-name">{modelLabel}</span>
              {/if}
              {#if thoughtLabel}
                <span class="thought-name">{thoughtLabel}</span>
              {/if}
            </button>
            {#if openMenu === "config"}
              <div class="popover menu-above config-popover">
                {#each orderedConfigOptions as opt, idx (opt.id)}
                  {#if idx > 0}
                    <div class="popover-sep"></div>
                  {/if}
                  <div class="popover-section">{opt.name}</div>
                  {#each opt.options as choice (choice.value)}
                    <button
                      type="button"
                      class="popover-item"
                      class:selected={choice.value === opt.currentValue}
                      onclick={() => {
                        onSetConfig(opt.id, choice.value);
                        openMenu = null;
                      }}
                    >
                      <span class="choice-text">
                        <span>{choice.name}</span>
                        {#if choice.description}
                          <span class="popover-item-desc">{choice.description}</span>
                        {/if}
                      </span>
                      {#if choice.value === opt.currentValue}
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                          <path
                            d="M3.5 8.5 6.5 11.5 12.5 5"
                            stroke="currentColor"
                            stroke-width="1.5"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        </svg>
                      {/if}
                    </button>
                  {/each}
                {/each}
              </div>
            {/if}
          </div>
        {/if}

        {#if selection}
          {@const sel = selection}
          <span class="toolbar-sep" aria-hidden="true"></span>
          <span class="sel-chip">
            <button
              type="button"
              class="sel-open"
              title={`${sel.filePath}:${sel.startLine}-${sel.endLine}`}
              onclick={() => onOpenFile(sel.filePath, sel.startLine)}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <path
                  d="M4 2.5h5l3 3v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linejoin="round"
                />
                <path
                  d="M9 2.5v3h3"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linejoin="round"
                />
              </svg>
              <span class="sel-label">
                {sel.fileName} · {sel.lineCount} {sel.lineCount === 1 ? "line" : "lines"}
              </span>
            </button>
            <button
              type="button"
              class="sel-dismiss"
              aria-label="Dismiss selection"
              onclick={onDismissSelection}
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
          </span>
        {/if}
      </div>

      <div class="toolbar-right">
        {#if usage && usage.used > 0}
          <span class="usage-badge" title={usageTitle(usage)}>
            {formatCompact(usage.used)}{usage.size ? ` / ${formatCompact(usage.size)}` : ""}
          </span>
        {/if}

        {#if modes.length > 0 && currentMode}
          <div class="menu-anchor">
            <button
              type="button"
              class="mode-pill"
              class:active={openMenu === "mode"}
              class:is-plan={currentMode.id === "plan"}
              class:is-bypass={isBypassMode}
              title="Switch mode (Shift+Tab)"
              onclick={() => toggleMenu("mode")}
            >
              {#if currentMode.id === "plan"}
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M3 4h10M3 8h7M3 12h5"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                  />
                </svg>
              {:else if currentMode.id === BYPASS_MODE_ID}
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M8 1.8 2.8 4v3.8c0 3.2 2.2 5.6 5.2 6.4 3-.8 5.2-3.2 5.2-6.4V4L8 1.8Z"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linejoin="round"
                  />
                  <path
                    d="M8 5.4v3.2"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                  />
                  <circle cx="8" cy="10.9" r="0.8" fill="currentColor" />
                </svg>
              {:else if currentMode.id === "auto"}
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M8.8 2 4 9h4l-.8 5L12 7H8l.8-5Z"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linejoin="round"
                  />
                </svg>
              {:else if currentMode.id === "accept-edits"}
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M11.2 2.8 13.2 4.8 5.5 12.5 3 13l.5-2.5 7.7-7.7Z"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linejoin="round"
                  />
                </svg>
              {:else}
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                  <circle
                    cx="8"
                    cy="8"
                    r="5"
                    stroke="currentColor"
                    stroke-width="1.5"
                  />
                </svg>
              {/if}
              <span>{currentMode.name}</span>
            </button>
            {#if openMenu === "mode"}
              <div class="popover menu-above menu-right">
                <div class="popover-section">Mode · Shift+Tab</div>
                {#each modes as mode (mode.id)}
                  <button
                    type="button"
                    class="popover-item"
                    class:selected={mode.id === currentModeId}
                    class:is-bypass={mode.id === BYPASS_MODE_ID}
                    onclick={() => {
                      onSetMode(mode.id);
                      openMenu = null;
                    }}
                  >
                    <span class="choice-text">
                      <span>{mode.name}</span>
                      {#if mode.description}
                        <span class="popover-item-desc">{mode.description}</span>
                      {/if}
                    </span>
                    {#if mode.id === currentModeId}
                      <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                        <path
                          d="M3.5 8.5 6.5 11.5 12.5 5"
                          stroke="currentColor"
                          stroke-width="1.5"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    {/if}
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        {/if}

        {#if running}
          <button
            type="button"
            class="action-btn stop-btn"
            title="Stop generation"
            aria-label="Stop generation"
            onclick={onCancel}
          >
            <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
              <rect x="3" y="3" width="10" height="10" rx="2" />
            </svg>
          </button>
        {/if}

        {#if !running || canSend}
          <button
            type="button"
            class="action-btn send-btn"
            class:ready={canSend}
            disabled={!canSend}
            title={running ? "Send follow-up" : "Send (Enter)"}
            aria-label={running ? "Send follow-up" : "Send message"}
            onclick={submit}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path
                d="M8 12.5V3.5M4.2 7.3 8 3.5l3.8 3.8"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        {/if}
      </div>
    </div>
  </div>
</div>

<style>
  .composer-wrap {
    position: relative;
    width: var(--agy-composer-width);
    margin-inline: auto;
    padding: 8px 14px 12px;
  }

  .slash-menu {
    left: 14px;
    right: 14px;
    bottom: calc(100% - 2px);
    max-width: none;
    max-height: 220px;
    overflow-y: auto;
  }

  .slash-cmd {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .slash-name {
    font-family: var(--agy-mono);
    font-size: 12px;
    font-weight: 500;
    color: var(--agy-fg);
  }

  .slash-badge {
    display: inline-flex;
    align-items: center;
    padding: 0 5px;
    height: 16px;
    border-radius: var(--agy-r-sm);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    font-size: 10px;
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .slash-hint {
    font-size: 11px;
    color: var(--agy-fg-subtle);
  }

  .slash-desc {
    max-width: 55%;
    min-width: 0;
    text-align: right;
  }

  .composer-box {
    display: flex;
    flex-direction: column;
    padding: 10px 10px 8px 12px;
    border-radius: var(--agy-r-lg);
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
    transition: border-color 120ms ease, background 120ms ease;
  }

  .composer-box:focus-within {
    border-color: var(--agy-border-focus);
  }

  .att-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 8px;
  }

  .att-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 210px;
    height: 24px;
    padding: 0 4px 0 7px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    font-size: 12px;
    color: var(--agy-fg);
  }

  .att-pill-img {
    height: auto;
    padding: 3px 6px 3px 3px;
  }

  .att-preview {
    width: 32px;
    height: 32px;
    object-fit: cover;
    border-radius: var(--agy-r-sm);
    flex-shrink: 0;
  }

  .att-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .att-bytes {
    font-size: 11px;
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .att-remove {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    border-radius: var(--agy-r-sm);
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
    transition: background 100ms ease, color 100ms ease;
  }

  .att-remove:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .composer-input-wrap {
    position: relative;
    width: 100%;
  }

  textarea,
  .composer-mirror {
    display: block;
    width: 100%;
    min-height: 24px;
    max-height: 180px;
    padding: 0;
    border: none;
    font-family: var(--agy-font);
    font-size: 13px;
    line-height: 1.45;
    letter-spacing: normal;
    word-spacing: normal;
    tab-size: 8;
  }

  textarea {
    position: relative;
    z-index: 1;
    background: transparent;
    color: var(--agy-fg);
    white-space: pre-wrap;
    overflow-wrap: break-word;
    word-break: normal;
    resize: none;
    outline: none;
  }

  textarea.has-divider {
    color: transparent;
    caret-color: var(--agy-fg);
  }

  textarea.has-divider::selection {
    background: var(--agy-selection);
    color: transparent;
  }

  textarea:focus-visible {
    outline: none;
  }

  textarea::placeholder {
    color: var(--agy-fg-subtle);
  }

  .composer-mirror {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    z-index: 0;
    color: var(--agy-fg);
    pointer-events: none;
    overflow: hidden;
    user-select: none;
  }

  .mirror-line {
    white-space: pre-wrap;
    overflow-wrap: break-word;
    word-break: normal;
    tab-size: 8;
  }

  .mirror-divider {
    position: relative;
    color: transparent;
  }

  .mirror-divider::before {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: 1px;
    background: var(--agy-border-strong);
  }

  .toolbar {
    margin-top: 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    flex-wrap: wrap;
  }

  .toolbar-left,
  .toolbar-right {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    flex-wrap: wrap;
  }

  .toolbar-right {
    margin-left: auto;
  }

  .toolbar-sep {
    width: 1px;
    height: 14px;
    margin: 0 2px;
    background: var(--agy-border);
    flex-shrink: 0;
  }

  @media (max-width: 480px) {
    .toolbar-sep {
      display: none;
    }
  }

  .menu-anchor {
    position: relative;
  }

  .menu-above {
    bottom: calc(100% + 6px);
    left: 0;
  }

  .menu-right {
    left: auto;
    right: 0;
  }

  .config-popover {
    min-width: 220px;
    max-height: 320px;
    overflow-y: auto;
  }

  .choice-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .model-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: var(--agy-ctrl-h);
    padding: 0 8px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-2);
    font-size: 12px;
    max-width: 220px;
    transition: background 120ms ease;
  }

  .model-pill:hover,
  .model-pill.active {
    background: var(--agy-surface-active);
  }

  .model-name {
    color: var(--agy-fg);
    font-weight: 450;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .thought-name {
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .sel-chip {
    display: inline-flex;
    align-items: center;
    height: var(--agy-ctrl-h);
    border-radius: var(--agy-r-md);
    color: var(--agy-fg-muted);
    max-width: 220px;
    transition: background 120ms ease, color 120ms ease;
  }

  .sel-chip:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .sel-open {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 100%;
    padding: 0 4px 0 7px;
    font-size: 12px;
    color: inherit;
    min-width: 0;
  }

  .sel-open svg {
    flex-shrink: 0;
  }

  .sel-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sel-dismiss {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    margin-right: 3px;
    border-radius: var(--agy-r-sm);
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
    transition: background 100ms ease, color 100ms ease;
  }

  .sel-dismiss:hover {
    background: var(--agy-surface-active);
    color: var(--agy-fg);
  }

  .usage-badge {
    font-size: 11px;
    font-family: var(--agy-mono);
    color: var(--agy-fg-subtle);
    padding: 0 4px;
    white-space: nowrap;
  }

  .mode-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: var(--agy-ctrl-h);
    padding: 0 8px;
    border-radius: var(--agy-r-md);
    font-size: 12px;
    color: var(--agy-fg-muted);
    transition: background 120ms ease, color 120ms ease;
  }

  .mode-pill:hover,
  .mode-pill.active {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .mode-pill.is-plan {
    background: color-mix(in srgb, var(--agy-accent) 16%, transparent);
    color: var(--agy-link);
  }

  .mode-pill.is-plan:hover,
  .mode-pill.is-plan.active {
    background: color-mix(in srgb, var(--agy-accent) 24%, transparent);
  }

  .mode-pill.is-bypass {
    background: color-mix(in srgb, var(--agy-warn) 16%, transparent);
    color: var(--agy-warn);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--agy-warn) 34%, transparent);
  }

  .mode-pill.is-bypass:hover,
  .mode-pill.is-bypass.active {
    background: color-mix(in srgb, var(--agy-warn) 24%, transparent);
    color: var(--agy-warn);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--agy-warn) 48%, transparent);
  }

  .popover-item.is-bypass {
    color: var(--agy-warn);
  }

  .popover-item.is-bypass:hover,
  .popover-item.is-bypass.selected {
    background: color-mix(in srgb, var(--agy-warn) 14%, transparent);
  }

  .action-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--agy-ctrl-h);
    height: var(--agy-ctrl-h);
    border-radius: var(--agy-r-md);
    flex-shrink: 0;
    transition: background 120ms ease, color 120ms ease;
  }

  .send-btn {
    background: var(--agy-surface-2);
    color: var(--agy-fg-subtle);
    cursor: default;
  }

  .send-btn.ready {
    background: var(--agy-accent);
    color: var(--agy-accent-fg);
    cursor: pointer;
  }

  .send-btn.ready:hover {
    background: var(--agy-accent-hover);
  }

  .stop-btn {
    background: var(--agy-surface-active);
    color: var(--agy-fg);
  }

  .stop-btn:hover {
    background: color-mix(in srgb, var(--agy-fg) 18%, transparent);
  }
</style>
