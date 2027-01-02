<script module lang="ts">
  interface ResolvedImage {
    dataUrl?: string;
    error?: string;
    version?: string;
  }

  const resolvedEntryIds = new WeakMap<ResolvedImage, number>();
  let nextResolvedEntryId = 1;

  function getResolvedEntryId(entry: ResolvedImage | undefined): number {
    if (!entry) {
      return 0;
    }
    let id = resolvedEntryIds.get(entry);
    if (id === undefined) {
      id = nextResolvedEntryId++;
      resolvedEntryIds.set(entry, id);
    }
    return id;
  }

  function buildResolvedKey(
    srcs: readonly string[],
    resolved: Record<string, ResolvedImage>,
  ): string {
    let key = "";
    for (let i = 0; i < srcs.length; i++) {
      if (i > 0) {
        key += "\0";
      }
      const src = srcs[i];
      const entry = resolved[src];
      key += entry
        ? `${src}=${getResolvedEntryId(entry)}:${entry.dataUrl ? 1 : 0}:${entry.version ?? ""}:${entry.error ?? ""}`
        : `${src}=0`;
    }
    return key;
  }
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import type {
    ChatMessage,
    MessagePart,
    NoticeAction,
    ToolCall,
    ToolDiff,
  } from "../../../src/types";
  import {
    EMPTY_IMAGE_REFS,
    extractMessageImageRefs,
    renderMarkdown,
  } from "./markdown";

  interface PreviewImage {
    src: string;
    alt: string;
    filePath?: string;
    localSrc?: string;
  }

  interface Props {
    message: ChatMessage;
    resolvedImages: Record<string, ResolvedImage>;
    onResolveImage: (src: string) => void;
    onPreviewImage: (image: PreviewImage) => void;
    onOpenFile: (path: string, line?: number) => void;
    onFileContextMenu?: (path: string, x: number, y: number) => void;
    onLinkContextMenu?: (url: string, x: number, y: number) => void;
    onImageContextMenu?: (
      src: string,
      filePath: string | undefined,
      x: number,
      y: number
    ) => void;
    onSelectionContextMenu?: (text: string, x: number, y: number) => void;
    onOpenDiff: (diff: ToolDiff) => void;
    onCopy: (text: string) => void;
    onNoticeAction: (messageId: string, actionId: NoticeAction["id"]) => void;
  }

  let {
    message,
    resolvedImages,
    onResolveImage,
    onPreviewImage,
    onOpenFile,
    onFileContextMenu,
    onLinkContextMenu,
    onImageContextMenu,
    onSelectionContextMenu,
    onOpenDiff,
    onCopy,
    onNoticeAction,
  }: Props = $props();

  type RenderBlock =
    | {
        kind: "thought";
        key: string;
        text: string;
        startedAt?: number;
        durationMs?: number;
      }
    | { kind: "tools"; key: string; tools: ToolCall[] }
    | { kind: "text"; key: string; html: string };

  type UserSegment =
    | { type: "text"; text: string }
    | { type: "divider" };

  const USER_COLLAPSE_CHARS = 500;
  const USER_COLLAPSE_LINES = 10;
  const DIVIDER_LINE_RE = /(?:^|\r?\n)---(?=\r?\n|$)/;

  function flushUserLines(
    segments: UserSegment[],
    buf: string[],
    afterDivider: boolean,
    beforeDivider: boolean
  ): void {
    let start = 0;
    let end = buf.length;
    if (afterDivider && start < end && buf[start] === "") {
      start += 1;
    }
    if (beforeDivider && start < end && buf[end - 1] === "") {
      end -= 1;
    }
    if (start >= end) {
      return;
    }
    const slice = buf.slice(start, end);
    if (slice[slice.length - 1] === "") {
      slice[slice.length - 1] = "\u200b";
    }
    segments.push({ type: "text", text: slice.join("\n") });
  }

  function splitUserDividers(text: string): UserSegment[] {
    if (!DIVIDER_LINE_RE.test(text)) {
      return [{ type: "text", text }];
    }
    const segments: UserSegment[] = [];
    let buf: string[] = [];
    let afterDivider = false;
    for (const line of text.split(/\r?\n/)) {
      if (line === "---") {
        flushUserLines(segments, buf, afterDivider, true);
        buf = [];
        segments.push({ type: "divider" });
        afterDivider = true;
      } else {
        buf.push(line);
      }
    }
    flushUserLines(segments, buf, afterDivider, false);
    return segments;
  }

  let userExpanded = $state(false);
  let answerOpen = $state(false);
  let expandedThoughts = $state<Record<string, boolean>>({});
  let expandedTools = $state<Record<string, boolean>>({});
  let bodyEl = $state<HTMLDivElement | null>(null);

  const answerSummary = $derived(
    (message.answers ?? [])
      .map((entry) => entry.answer.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(" · ")
  );

  const isLongUserText = $derived(
    message.role === "user" &&
      (message.text.length > USER_COLLAPSE_CHARS ||
        message.text.split("\n").length > USER_COLLAPSE_LINES)
  );
  const userCollapsed = $derived(isLongUserText && !userExpanded);
  const userSegments = $derived(
    message.role === "user" && message.text
      ? splitUserDividers(message.text)
      : []
  );

  const renderBlocks = $derived.by((): RenderBlock[] => {
    if (message.role !== "assistant") {
      return [];
    }
    const toolMap = new Map<string, ToolCall>();
    for (const tool of message.tools ?? []) {
      toolMap.set(tool.id, tool);
    }

    const parts: MessagePart[] = message.parts?.length
      ? message.parts
      : [
          ...(message.thoughts ? [{ type: "thought" as const, text: message.thoughts }] : []),
          ...(message.tools ?? []).map((t) => ({ type: "tool" as const, toolCallId: t.id })),
          ...(message.text ? [{ type: "text" as const, text: message.text }] : []),
        ];

    const blocks: RenderBlock[] = [];
    let thoughtIdx = 0;
    let textIdx = 0;
    let toolGroupIdx = 0;

    for (const part of parts) {
      if (part.type === "thought") {
        if (!part.text) {
          continue;
        }
        blocks.push({
          kind: "thought",
          key: `thought-${thoughtIdx++}`,
          text: part.text,
          startedAt: part.startedAt,
          durationMs: part.durationMs,
        });
      } else if (part.type === "tool") {
        const tool = toolMap.get(part.toolCallId);
        if (!tool) {
          continue;
        }
        const prev = blocks[blocks.length - 1];
        if (prev && prev.kind === "tools") {
          prev.tools.push(tool);
        } else {
          blocks.push({ kind: "tools", key: `tools-${toolGroupIdx++}`, tools: [tool] });
        }
      } else if (part.type === "text") {
        const html = renderMarkdown(part.text);
        if (!html) {
          continue;
        }
        blocks.push({ kind: "text", key: `text-${textIdx++}`, html });
      }
    }
    return blocks;
  });

  const imageRefs = $derived.by(() => {
    if (message.role !== "assistant") {
      return EMPTY_IMAGE_REFS;
    }
    if (message.parts?.length) {
      const texts: string[] = [];
      for (const p of message.parts) {
        if (p.type === "text" && p.text) {
          texts.push(p.text);
        }
      }
      return extractMessageImageRefs(texts);
    }
    return message.text
      ? extractMessageImageRefs([message.text])
      : EMPTY_IMAGE_REFS;
  });

  const linkedImageHrefs = $derived(imageRefs.linked);
  const embeddedLocalSrcs = $derived(imageRefs.embedded);

  const embeddedResolvedKey = $derived(
    embeddedLocalSrcs.length > 0
      ? buildResolvedKey(embeddedLocalSrcs, resolvedImages)
      : ""
  );

  const linkedResolvedKey = $derived(
    linkedImageHrefs.length > 0
      ? buildResolvedKey(linkedImageHrefs, resolvedImages)
      : ""
  );

  function imageLabel(href: string): string {
    const clean = href.split(/[?#]/, 1)[0];
    const raw = baseName(clean);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  const assistantImages = $derived.by(() => {
    if (message.role !== "assistant") {
      return [] as Array<{
        id: string;
        src: string;
        alt: string;
        filePath?: string;
        localSrc?: string;
      }>;
    }
    const list: Array<{
      id: string;
      src: string;
      alt: string;
      filePath?: string;
      localSrc?: string;
    }> = [];
    if (message.images?.length) {
      for (const img of message.images) {
        list.push({
          id: `inline:${img.id}`,
          src: `data:${img.mimeType};base64,${img.data}`,
          alt: img.name || "Image",
        });
      }
    }
    if (linkedResolvedKey) {
      const resolved = untrack(() => resolvedImages);
      for (const href of linkedImageHrefs) {
        const dataUrl = resolved[href]?.dataUrl;
        if (dataUrl) {
          list.push({
            id: `linked:${href}`,
            src: dataUrl,
            alt: imageLabel(href),
            filePath: href,
            localSrc: href,
          });
        }
      }
    }
    return list;
  });

  const streamLabel = $derived.by(() => {
    const activeTool = message.tools?.some(
      (tool) => tool.status === "in_progress" || tool.status === "pending"
    );
    if (activeTool) {
      return "Working…";
    }
    if (message.parts?.length) {
      const lastPart = message.parts[message.parts.length - 1];
      if (lastPart.type === "thought") {
        return "Thinking…";
      }
      if (lastPart.type === "text") {
        return "Writing…";
      }
    }
    if (message.text) {
      return "Writing…";
    }
    return "Thinking…";
  });

  function toggleThought(key: string): void {
    expandedThoughts = { ...expandedThoughts, [key]: !expandedThoughts[key] };
  }

  function toggleTool(id: string): void {
    expandedTools = { ...expandedTools, [id]: !expandedTools[id] };
  }

  function handleContextMenu(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    const fileLink = target?.closest<HTMLAnchorElement>("a[data-file-href]");
    const fileHref = fileLink?.dataset.fileHref;
    if (fileHref && onFileContextMenu) {
      event.preventDefault();
      onFileContextMenu(fileHref, event.clientX, event.clientY);
      return;
    }

    const fileBtn = target?.closest<HTMLButtonElement>("button[data-file-path]");
    const filePath = fileBtn?.dataset.filePath;
    if (filePath && onFileContextMenu) {
      event.preventDefault();
      onFileContextMenu(filePath, event.clientX, event.clientY);
      return;
    }

    const anchor = target?.closest<HTMLAnchorElement>("a[href]");
    const rawHref = anchor?.getAttribute("href");
    if (rawHref && /^(?:https?:|mailto:)/i.test(rawHref) && onLinkContextMenu) {
      event.preventDefault();
      onLinkContextMenu(rawHref, event.clientX, event.clientY);
      return;
    }

    const imageCard = target?.closest<HTMLElement>("[data-image-src]");
    if (imageCard && onImageContextMenu) {
      const src = imageCard.dataset.imageSrc;
      if (src) {
        event.preventDefault();
        onImageContextMenu(
          src,
          imageCard.dataset.imagePath || undefined,
          event.clientX,
          event.clientY
        );
        return;
      }
    }

    const img = target?.closest<HTMLImageElement>("img");
    if (img && onImageContextMenu) {
      const src = img.getAttribute("src") || "";
      const localSrc = img.getAttribute("data-local-src") || undefined;
      if (src || localSrc) {
        event.preventDefault();
        onImageContextMenu(src, localSrc, event.clientX, event.clientY);
        return;
      }
    }

    const selected = window.getSelection()?.toString() ?? "";
    if (selected && onSelectionContextMenu) {
      event.preventDefault();
      onSelectionContextMenu(selected, event.clientX, event.clientY);
    }
  }

  function hasToolBody(tool: ToolCall): boolean {
    return Boolean(tool.input || tool.output);
  }

  function baseName(filePath: string): string {
    const parts = filePath.split(/[\\/]/);
    return parts[parts.length - 1] || filePath;
  }

  function formatToolTitle(title: string): string {
    return title.replace(
      /(?:^|(?<=[\s"'`(=:]))\/?(?:Users|home)\/[^/\s"'`),:]+(?=\/|$|[\s"'`),:])/g,
      "~"
    );
  }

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

  function formatDuration(ms: number, live: boolean): string {
    if (!live && ms < 1000) {
      return "<1s";
    }
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    if (totalSec < 60) {
      return `${totalSec}s`;
    }
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}m ${String(secs).padStart(2, "0")}s`;
  }

  function formatShortCount(count: number): string {
    if (count >= 1_000_000) {
      const m = count / 1_000_000;
      return `${(m >= 100 ? m.toFixed(0) : m.toFixed(1)).replace(/\.0$/, "")}M`;
    }
    if (count >= 1_000) {
      const k = count / 1_000;
      return `${(k >= 100 ? k.toFixed(0) : k.toFixed(1)).replace(/\.0$/, "")}K`;
    }
    return `${Math.round(count)}`;
  }

  function tokenUnit(count: number): string {
    return Math.round(count) === 1 ? "token" : "tokens";
  }

  function formatTokens(count: number): string {
    return `${formatShortCount(count)} ${tokenUnit(count)}`;
  }

  function estimateTokens(text: string): number {
    const trimmed = text.trim();
    return trimmed ? Math.max(1, Math.round(trimmed.length / 4)) : 0;
  }

  const hasActiveThought = $derived.by(() => {
    if (!message.streaming || renderBlocks.length === 0) {
      return false;
    }
    const last = renderBlocks[renderBlocks.length - 1];
    return last.kind === "thought" && last.durationMs === undefined;
  });

  const thoughtBlockCount = $derived(
    renderBlocks.filter((b) => b.kind === "thought").length
  );

  let nowTick = $state(Date.now());

  $effect(() => {
    if (!hasActiveThought) {
      return;
    }
    nowTick = Date.now();
    const timer = window.setInterval(() => {
      nowTick = Date.now();
    }, 1000);
    return () => window.clearInterval(timer);
  });

  function getThoughtHeader(
    block: Extract<RenderBlock, { kind: "thought" }>,
    active: boolean
  ): { text: string; title?: string } {
    if (active) {
      const elapsedMs =
        block.startedAt !== undefined ? Math.max(0, nowTick - block.startedAt) : 0;
      const duration = formatDuration(elapsedMs, true);
      const est = estimateTokens(block.text);
      return {
        text:
          est > 0
            ? `Thinking for ${duration} (~${formatTokens(est)})`
            : `Thinking for ${duration}`,
        title:
          est > 0
            ? "Elapsed thinking time and estimated tokens"
            : "Elapsed thinking time",
      };
    }

    const hasDuration = block.durationMs !== undefined;
    const durationPart =
      hasDuration && block.durationMs !== undefined
        ? ` for ${formatDuration(block.durationMs, false)}`
        : "";

    const exactThoughtTokens = message.turnUsage?.thoughtTokens;
    let tokenPart = "";
    let tokenKind: "none" | "exact" | "estimated" = "none";
    if (
      !message.streaming &&
      thoughtBlockCount === 1 &&
      exactThoughtTokens !== undefined &&
      exactThoughtTokens > 0
    ) {
      tokenPart = ` (${formatTokens(exactThoughtTokens)})`;
      tokenKind = "exact";
    } else if (block.startedAt !== undefined || block.durationMs !== undefined) {
      const est = estimateTokens(block.text);
      if (est > 0) {
        tokenPart = ` (~${formatTokens(est)})`;
        tokenKind = "estimated";
      }
    }

    let title: string | undefined;
    if (tokenKind === "exact") {
      title = hasDuration
        ? "Thinking duration and exact thinking tokens"
        : "Exact thinking tokens";
    } else if (tokenKind === "estimated") {
      title = hasDuration
        ? "Thinking duration and approximate estimated tokens"
        : "Approximate estimated thinking tokens";
    } else if (hasDuration) {
      title = "Thinking duration";
    }

    return {
      text: `Thought${durationPart}${tokenPart}`,
      title,
    };
  }

  const turnUsageDisplay = $derived.by(() => {
    if (message.streaming || !message.turnUsage) {
      return null;
    }
    const u = message.turnUsage;
    const thought = u.thoughtTokens ?? 0;
    const output = u.outputTokens ?? 0;
    const total = u.totalTokens ?? 0;
    if (thought <= 0 && output <= 0 && total <= 0) {
      return null;
    }
    let summary: string;
    if (thought > 0 && output > 0) {
      summary = `${formatShortCount(thought)} thinking ${tokenUnit(thought)}, ${formatShortCount(output)} output ${tokenUnit(output)}`;
    } else if (output > 0) {
      summary = `${formatShortCount(output)} output ${tokenUnit(output)}`;
    } else if (thought > 0) {
      summary = `${formatShortCount(thought)} thinking ${tokenUnit(thought)}`;
    } else {
      summary = formatTokens(total);
    }

    const tooltipParts: string[] = [];
    let lastTooltipCount = 0;
    if (u.inputTokens && u.inputTokens > 0) {
      tooltipParts.push(`Input: ${u.inputTokens.toLocaleString()}`);
      lastTooltipCount = u.inputTokens;
    }
    if (u.cachedReadTokens && u.cachedReadTokens > 0) {
      tooltipParts.push(`Cached read: ${u.cachedReadTokens.toLocaleString()}`);
      lastTooltipCount = u.cachedReadTokens;
    }
    if (u.cachedWriteTokens && u.cachedWriteTokens > 0) {
      tooltipParts.push(`Cached write: ${u.cachedWriteTokens.toLocaleString()}`);
      lastTooltipCount = u.cachedWriteTokens;
    }
    if (thought > 0) {
      tooltipParts.push(`Thinking: ${thought.toLocaleString()}`);
      lastTooltipCount = thought;
    }
    if (output > 0) {
      tooltipParts.push(`Output: ${output.toLocaleString()}`);
      lastTooltipCount = output;
    }
    if (total > 0) {
      tooltipParts.push(`Total: ${total.toLocaleString()}`);
      lastTooltipCount = total;
    }
    const tooltipUnit =
      tooltipParts.length === 1 ? tokenUnit(lastTooltipCount) : "tokens";
    return {
      summary,
      tooltip: `${tooltipParts.join(", ")} ${tooltipUnit}`,
    };
  });

  $effect(() => {
    if (!linkedResolvedKey) {
      return;
    }
    const resolved = untrack(() => resolvedImages);
    for (const href of linkedImageHrefs) {
      if (!resolved[href]) {
        onResolveImage(href);
      }
    }
  });

  $effect(() => {
    if (!embeddedResolvedKey) {
      return;
    }
    const el = bodyEl;
    renderBlocks;
    if (!el) {
      return;
    }
    const resolved = untrack(() => resolvedImages);
    const imgs = el.querySelectorAll<HTMLImageElement>("img[data-local-src]");
    for (const img of imgs) {
      const raw = img.dataset.localSrc;
      if (!raw) {
        continue;
      }
      const entry = resolved[raw];
      if (!entry) {
        onResolveImage(raw);
        continue;
      }
      if (entry.dataUrl) {
        if (img.getAttribute("src") !== entry.dataUrl) {
          img.src = entry.dataUrl;
        }
        img.classList.remove("is-local", "is-broken");
      } else {
        img.removeAttribute("src");
        img.classList.remove("is-local");
        img.classList.add("is-broken");
      }
    }
  });

  $effect(() => {
    const el = bodyEl;
    if (!el) {
      return;
    }
    function handleClick(event: MouseEvent): void {
      const target = event.target as HTMLElement | null;
      const btn = target?.closest<HTMLButtonElement>("[data-copy-code]");
      if (btn) {
        const code = btn.closest(".md-code")?.querySelector("pre code")?.textContent ?? "";
        onCopy(code);
        btn.textContent = "Copied";
        window.setTimeout(() => {
          btn.textContent = "Copy";
        }, 1400);
        return;
      }
      const img = target?.closest<HTMLImageElement>("img.md-img");
      if (img && img.getAttribute("src")) {
        event.preventDefault();
        const localSrc = img.dataset.localSrc;
        onPreviewImage({
          src: img.src,
          alt: img.alt,
          filePath: localSrc,
          localSrc,
        });
        return;
      }
      const fileLink = target?.closest<HTMLAnchorElement>("a[data-file-href]");
      if (fileLink) {
        const href = fileLink.dataset.fileHref;
        if (href) {
          event.preventDefault();
          onOpenFile(href);
        }
      }
    }
    el.addEventListener("click", handleClick);
    return () => el.removeEventListener("click", handleClick);
  });
</script>

{#if message.answers?.length}
  <article class="msg msg-answer" oncontextmenu={handleContextMenu}>
    <div class="answer-card">
      <div class="answer-head-wrap" class:open={answerOpen}>
        <button
          type="button"
          class="answer-head"
          aria-expanded={answerOpen}
          onclick={() => (answerOpen = !answerOpen)}
        >
          <span class="answer-title">
            <svg
              class="answer-icon"
              width="13"
              height="13"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.4" />
              <path
                d="M5.25 8.1 7.1 9.95 10.75 6.25"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span class="answer-label">Answered</span>
            {#if !answerOpen && answerSummary}
              <span class="answer-summary" title={answerSummary}>{answerSummary}</span>
            {/if}
          </span>
          <span class="answer-meta">
            {#if message.answers.length > 1}
              <span class="answer-count">{message.answers.length} questions</span>
            {/if}
            <svg
              class="chevron"
              class:open={answerOpen}
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M6 4.5 10 8l-4 3.5"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </span>
        </button>
      </div>
      {#if answerOpen}
        <div class="answer-list">
          {#each message.answers as entry, idx (idx)}
            <div class="answer-row">
              {#if entry.question}
                <span class="answer-q">{entry.question}</span>
              {/if}
              <span class="answer-a">{entry.answer}</span>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </article>
{:else if message.role === "user"}
  <article class="msg msg-user" oncontextmenu={handleContextMenu}>
    <div class="user-card">
      {#if message.attachments?.length}
        <div class="chips">
          {#each message.attachments as att (att.id)}
            {#if att.kind === "image" && att.content}
              {@const src = `data:${att.mimeType};base64,${att.content}`}
              <button
                type="button"
                class="att-chip att-image"
                data-image-src={src}
                data-image-path={att.path}
                onclick={() => onPreviewImage({ src, alt: att.name, filePath: att.path })}
              >
                <img class="att-thumb" {src} alt={att.name} />
                <span class="att-name">{att.name}</span>
              </button>
            {:else}
              <span class="att-chip">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M4 2.5h5l3 3v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"
                    stroke="currentColor"
                    stroke-width="1.3"
                  />
                  <path d="M9 2.5v3h3" stroke="currentColor" stroke-width="1.3" />
                </svg>
                <span class="att-name">{att.name}</span>
                {#if att.size}
                  <span class="att-size">{formatBytes(att.size)}</span>
                {/if}
              </span>
            {/if}
          {/each}
        </div>
      {/if}

      {#if message.images?.length}
        <div class="chips">
          {#each message.images as img (img.id)}
            {@const src = `data:${img.mimeType};base64,${img.data}`}
            {@const alt = img.name || "Image"}
            <button
              type="button"
              class="att-chip att-image"
              data-image-src={src}
              onclick={() => onPreviewImage({ src, alt })}
            >
              <img class="att-thumb" {src} {alt} />
              <span class="att-name">{alt}</span>
            </button>
          {/each}
        </div>
      {/if}

      {#if message.selection}
        {@const sel = message.selection}
        <div class="chips">
          <button
            type="button"
            class="sel-chip"
            data-file-path={sel.filePath}
            onclick={() => onOpenFile(sel.filePath, sel.startLine)}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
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
            <span>{sel.fileName}:{sel.startLine}-{sel.endLine}</span>
          </button>
        </div>
      {/if}

      {#if message.text}
        <div class="user-text-wrap" class:collapsed={userCollapsed}>
          {#if userSegments.length === 1 && userSegments[0].type === "text"}
            <div class="user-text">{message.text}</div>
          {:else}
            <div class="user-text has-divider">
              {#each userSegments as seg, idx (idx)}
                {#if seg.type === "divider"}
                  <hr class="user-divider" />
                {:else}
                  <div class="user-segment">{seg.text}</div>
                {/if}
              {/each}
            </div>
          {/if}
        </div>
        {#if isLongUserText}
          <button
            type="button"
            class="user-toggle"
            aria-expanded={userExpanded}
            onclick={() => (userExpanded = !userExpanded)}
          >
            <span>{userExpanded ? "Show less" : "Show more"}</span>
            <svg
              class="user-toggle-chevron"
              class:open={userExpanded}
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4.5 6 8 9.5 11.5 6"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        {/if}
      {/if}

      {#if message.masked?.length}
        <div class="masked-pill" title="Sensitive data was masked before sending">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M8 1.75 3 3.75v3.9c0 3.2 2.13 5.75 5 6.6 2.87-.85 5-3.4 5-6.6v-3.9L8 1.75Z"
              stroke="currentColor"
              stroke-width="1.35"
              stroke-linejoin="round"
            />
          </svg>
          <span>Masked: {message.masked.join(", ")}</span>
        </div>
      {/if}
    </div>
  </article>
{:else if message.role === "notice"}
  <article
    class="msg msg-notice"
    class:is-error={message.tone === "error"}
    role={message.tone === "error" ? "alert" : "status"}
  >
    <span class="notice-text">{message.text}</span>
    {#if message.action}
      {@const action = message.action}
      <button
        type="button"
        class="notice-action"
        onclick={() => onNoticeAction(message.id, action.id)}
      >
        {action.label}
      </button>
    {/if}
  </article>
{:else}
  <article class="msg msg-assistant" oncontextmenu={handleContextMenu}>
    {#if renderBlocks.length > 0}
      <div class="assistant-body" bind:this={bodyEl}>
        {#each renderBlocks as block, idx (block.key)}
          {#if block.kind === "thought"}
            {@const open = Boolean(expandedThoughts[block.key])}
            {@const activeThought = Boolean(
              message.streaming &&
                idx === renderBlocks.length - 1 &&
                block.durationMs === undefined
            )}
            {@const header = getThoughtHeader(block, activeThought)}
            <div class="thought-box">
              <button
                type="button"
                class="thought-toggle"
                aria-expanded={open}
                onclick={() => toggleThought(block.key)}
              >
                <svg
                  class="chevron"
                  class:open={open}
                  aria-hidden="true"
                  width="12"
                  height="12"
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
                {#if activeThought}
                  <span class="pulse-dot" aria-hidden="true"></span>
                {/if}
                <span class="thought-text" title={header.title}>{header.text}</span>
              </button>
              {#if open}
                <div class="thought-body">{block.text}</div>
              {/if}
            </div>
          {:else if block.kind === "tools"}
            <div class="tools">
              {#each block.tools as tool (tool.id)}
                {@const expandable = hasToolBody(tool)}
                {@const open = Boolean(expandedTools[tool.id])}
                <div class="tool-card">
                  <div class="tool-head">
                    <button
                      type="button"
                      class="tool-main"
                      disabled={!expandable}
                      aria-expanded={expandable ? open : undefined}
                      onclick={() => expandable && toggleTool(tool.id)}
                    >
                      <span class="tool-status">
                        {#if tool.status === "in_progress"}
                          <span class="pulse-dot"></span>
                        {:else}
                          <span class={`status-dot status-${tool.status}`}></span>
                        {/if}
                      </span>
                      <span class="tool-title" title={tool.title}>{formatToolTitle(tool.title)}</span>
                      {#if expandable}
                        <svg
                          class="chevron tool-chevron"
                          class:open={open}
                          width="12"
                          height="12"
                          viewBox="0 0 16 16"
                          fill="none"
                        >
                          <path
                            d="M6 4.5 10 8l-4 3.5"
                            stroke="currentColor"
                            stroke-width="1.4"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        </svg>
                      {/if}
                    </button>

                    {#if tool.locations?.length || tool.diff}
                      <div class="tool-meta">
                        {#if tool.locations?.length}
                          {#each tool.locations as loc (`${loc.path}:${loc.line ?? ""}`)}
                            <button
                              type="button"
                              class="loc-btn"
                              title={loc.path}
                              data-file-path={loc.path}
                              onclick={() => onOpenFile(loc.path, loc.line)}
                            >
                              {baseName(loc.path)}{loc.line ? `:${loc.line}` : ""}
                            </button>
                          {/each}
                        {/if}
                        {#if tool.diff}
                          {@const diff = tool.diff}
                          <button
                            type="button"
                            class="diff-btn"
                            onclick={() => onOpenDiff(diff)}
                          >
                            View diff
                          </button>
                        {/if}
                      </div>
                    {/if}
                  </div>

                  {#if open && expandable}
                    <div class="tool-body">
                      {#if tool.input}
                        <div class="tool-section">
                          <div class="tool-label">Input</div>
                          <pre>{tool.input}</pre>
                        </div>
                      {/if}
                      {#if tool.output}
                        <div class="tool-section">
                          <div class="tool-label">Output</div>
                          <pre>{tool.output}</pre>
                        </div>
                      {/if}
                    </div>
                  {/if}

                  {#if tool.images?.length}
                    <div class="tool-images">
                      {#each tool.images as img (img.id)}
                        {@const src = `data:${img.mimeType};base64,${img.data}`}
                        {@const alt = img.name || tool.title}
                        <button
                          type="button"
                          class="msg-image-card"
                          data-image-src={src}
                          onclick={() => onPreviewImage({ src, alt })}
                        >
                          <img {src} {alt} loading="lazy" />
                        </button>
                      {/each}
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          {:else}
            <div class="md">
              {@html block.html}
            </div>
          {/if}
        {/each}
      </div>
    {/if}

    {#if assistantImages.length > 0}
      <div class="msg-images">
        {#each assistantImages as img (img.id)}
          <button
            type="button"
            class="msg-image-card"
            data-image-src={img.src}
            data-image-path={img.filePath}
            onclick={() =>
              onPreviewImage({
                src: img.src,
                alt: img.alt,
                filePath: img.filePath,
                localSrc: img.localSrc,
              })
            }
          >
            <img src={img.src} alt={img.alt} loading="lazy" />
            {#if img.filePath}
              <span class="msg-image-caption">{img.alt}</span>
            {/if}
          </button>
        {/each}
      </div>
    {/if}

    {#if turnUsageDisplay}
      <div
        class="turn-usage"
        title={turnUsageDisplay.tooltip}
        aria-label={turnUsageDisplay.tooltip}
      >
        {turnUsageDisplay.summary}
      </div>
    {/if}

    {#if message.streaming}
      <div class="stream-indicator" role="status" aria-label={streamLabel}>
        <span class="stream-label">{streamLabel}</span>
      </div>
    {/if}
  </article>
{/if}

<style>
  .msg {
    width: 100%;
    contain: layout style;
  }

  .answer-card {
    width: 100%;
    min-width: 0;
    border: 1px solid var(--agy-border);
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-1);
    overflow: hidden;
  }

  .answer-head-wrap {
    display: flex;
    align-items: center;
    min-height: 28px;
    padding: 2px 4px;
  }

  .answer-head-wrap.open {
    border-bottom: 1px solid var(--agy-border);
  }

  .answer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    min-width: 0;
    min-height: 24px;
    padding: 0 6px;
    border-radius: var(--agy-r-sm);
    text-align: left;
    transition: background 120ms ease;
  }

  .answer-head:hover {
    background: var(--agy-surface-hover);
  }

  .answer-title {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    flex: 1;
  }

  .answer-icon {
    color: var(--agy-success);
    flex-shrink: 0;
  }

  .answer-label {
    font-size: 12px;
    font-weight: 500;
    color: var(--agy-fg);
    flex-shrink: 0;
  }

  .answer-summary {
    font-size: 12px;
    color: var(--agy-fg-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  .answer-meta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .answer-row {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 8px 10px;
    min-width: 0;
  }

  .answer-row + .answer-row {
    border-top: 1px solid var(--agy-border);
  }

  .answer-q {
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--agy-fg-muted);
    overflow-wrap: anywhere;
  }

  .answer-a {
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1.45;
    color: var(--agy-fg);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .msg-user {
    display: flex;
    justify-content: flex-end;
  }

  .user-card {
    max-width: 90%;
    min-width: 0;
    overflow: hidden;
    padding: 9px 12px;
    border-radius: 8px;
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .user-text-wrap {
    position: relative;
    min-width: 0;
  }

  .user-text-wrap.collapsed {
    max-height: 160px;
    overflow: hidden;
  }

  .user-text-wrap.collapsed::after {
    content: "";
    position: absolute;
    inset: auto 0 0 0;
    height: 36px;
    pointer-events: none;
    background: linear-gradient(to bottom, transparent, var(--agy-surface-1));
  }

  .user-text {
    min-width: 0;
    white-space: pre-wrap;
    word-break: break-word;
    overflow-wrap: anywhere;
    font-size: 13px;
    color: var(--agy-fg);
    line-height: 1.5;
  }

  .user-text.has-divider {
    white-space: normal;
  }

  .user-segment {
    white-space: pre-wrap;
  }

  .user-divider {
    width: 100%;
    min-width: 48px;
    border: none;
    border-top: 1px solid var(--agy-border-strong);
    margin: 8px 0;
  }

  .user-toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    align-self: flex-start;
    height: 22px;
    padding: 0 6px;
    margin-left: -6px;
    border-radius: var(--agy-r-sm);
    font-size: 11.5px;
    color: var(--agy-fg-muted);
    transition: background 120ms ease, color 120ms ease;
  }

  .user-toggle:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .user-toggle-chevron {
    transition: transform 120ms ease;
    flex-shrink: 0;
  }

  .user-toggle-chevron.open {
    transform: rotate(180deg);
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .att-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 220px;
    height: 24px;
    padding: 0 7px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    font-size: 12px;
    color: var(--agy-fg);
  }

  .att-image {
    height: auto;
    padding: 3px 7px 3px 3px;
    cursor: zoom-in;
    transition: background 120ms ease, border-color 120ms ease;
  }

  .att-image:hover {
    background: var(--agy-surface-active);
    border-color: var(--agy-border-strong);
  }

  .att-thumb {
    width: 24px;
    height: 24px;
    object-fit: cover;
    border-radius: var(--agy-r-sm);
    flex-shrink: 0;
  }

  .att-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .att-size {
    color: var(--agy-fg-subtle);
    font-size: 11px;
    flex-shrink: 0;
  }

  .sel-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 7px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    font-family: var(--agy-mono);
    font-size: 11px;
    color: var(--agy-fg-muted);
    transition: background 120ms ease, color 120ms ease;
  }

  .sel-chip:hover {
    color: var(--agy-fg);
    background: var(--agy-surface-active);
  }

  .masked-pill {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    gap: 4px;
    padding: 2px 7px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    font-size: 11px;
    line-height: 1.3;
    color: var(--agy-fg-subtle);
  }

  .masked-pill svg {
    flex-shrink: 0;
  }

  .msg-assistant,
  .assistant-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .msg-notice {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: -6px;
  }

  .notice-text {
    font-size: 12px;
    font-style: italic;
    line-height: 1.45;
    color: var(--agy-fg-muted);
    word-break: break-word;
  }

  .msg-notice.is-error .notice-text {
    color: var(--agy-danger);
  }

  .notice-action {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid var(--agy-border);
    background: var(--agy-surface-1);
    color: var(--agy-fg);
    font-size: 11.5px;
    font-weight: 500;
    line-height: 1;
    transition: background 120ms ease, border-color 120ms ease;
  }

  .notice-action:hover {
    background: var(--agy-surface-hover);
    border-color: var(--agy-border-strong);
  }

  .thought-box {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .thought-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    align-self: flex-start;
    max-width: calc(100% + 6px);
    min-width: 0;
    height: 24px;
    padding: 0 6px;
    margin-left: -6px;
    border-radius: var(--agy-r-md);
    font-size: 12px;
    color: var(--agy-fg-muted);
    transition: background 120ms ease, color 120ms ease;
  }

  .thought-toggle > :not(.thought-text) {
    flex-shrink: 0;
  }

  .thought-toggle:hover {
    color: var(--agy-fg);
    background: var(--agy-surface-hover);
  }

  .thought-text {
    font-size: 12px;
    font-weight: 400;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .turn-usage {
    align-self: flex-start;
    max-width: 100%;
    font-size: 12px;
    line-height: 1.35;
    color: var(--agy-fg-muted);
    font-variant-numeric: tabular-nums;
    margin-top: 2px;
    cursor: default;
  }

  .thought-body {
    padding: 4px 0 4px 10px;
    margin-left: 5px;
    border-left: 2px solid var(--agy-border-strong);
    color: var(--agy-fg-muted);
    font-size: 12px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 260px;
    overflow-y: auto;
  }

  .chevron {
    transition: transform 120ms ease;
    flex-shrink: 0;
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .tools {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .tool-card {
    border: 1px solid var(--agy-border);
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-1);
    overflow: hidden;
  }

  .tool-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-height: 28px;
    padding: 2px 4px;
  }

  .tool-main {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1;
    min-width: 0;
    height: 24px;
    padding: 0 6px;
    border-radius: var(--agy-r-sm);
    text-align: left;
    font-size: 12px;
    color: var(--agy-fg);
    transition: background 120ms ease;
  }

  .tool-main:not(:disabled):hover {
    background: var(--agy-surface-hover);
  }

  .tool-status {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    flex-shrink: 0;
  }

  .status-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--agy-fg-subtle);
  }

  .status-completed {
    background: var(--agy-success);
  }

  .status-failed {
    background: var(--agy-danger);
  }

  .tool-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tool-chevron {
    color: var(--agy-fg-subtle);
    margin-left: 2px;
  }

  .tool-meta {
    display: flex;
    align-items: center;
    gap: 4px;
    padding-right: 2px;
    flex-shrink: 0;
  }

  .loc-btn,
  .diff-btn {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 6px;
    border-radius: var(--agy-r-sm);
    font-size: 11px;
    transition: background 120ms ease, color 120ms ease;
  }

  .loc-btn {
    font-family: var(--agy-mono);
    color: var(--agy-fg-subtle);
  }

  .loc-btn:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .diff-btn {
    color: var(--agy-link);
  }

  .diff-btn:hover {
    background: var(--agy-surface-hover);
  }

  .tool-body {
    border-top: 1px solid var(--agy-border);
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .tool-section {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .tool-label {
    font-size: 10.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--agy-fg-subtle);
  }

  .tool-section pre {
    font-family: var(--agy-mono);
    font-size: 11.5px;
    line-height: 1.45;
    padding: 6px 8px;
    border-radius: var(--agy-r-sm);
    background: var(--agy-surface-2);
    color: var(--agy-fg-muted);
    max-height: 180px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .tool-images {
    border-top: 1px solid var(--agy-border);
    padding: 8px 10px;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .msg-images {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 2px;
  }

  .msg-image-card {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    max-width: 100%;
    padding: 8px 10px;
    border-radius: var(--agy-r-md);
    border: 1px solid var(--agy-border);
    background: var(--agy-surface-1);
    cursor: zoom-in;
    transition: border-color 120ms ease, background 120ms ease;
  }

  .msg-image-card:hover {
    border-color: var(--agy-border-strong);
    background: var(--agy-surface-2);
  }

  .msg-image-card img {
    display: block;
    max-width: 100%;
    max-height: 200px;
    width: auto;
    height: auto;
    border-radius: var(--agy-r-sm);
    object-fit: contain;
  }

  .msg-image-caption {
    max-width: 240px;
    padding: 0 2px;
    font-size: 11px;
    color: var(--agy-fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .stream-indicator {
    display: inline-flex;
    align-items: center;
    padding: 4px 0 2px;
    color: var(--agy-fg-muted);
  }

  .stream-label {
    font-size: 12.5px;
    font-weight: 450;
    background: linear-gradient(
      90deg,
      var(--agy-fg-subtle) 0%,
      var(--agy-fg) 45%,
      var(--agy-fg-subtle) 100%
    );
    background-size: 200% 100%;
    background-clip: text;
    -webkit-background-clip: text;
    color: transparent;
    animation: agy-shimmer 1.8s linear infinite;
  }

  @keyframes agy-shimmer {
    0% {
      background-position: 100% 0;
    }
    100% {
      background-position: -100% 0;
    }
  }
</style>
