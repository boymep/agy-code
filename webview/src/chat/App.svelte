<script lang="ts">
  import { tick } from "svelte";
  import {
    reconcileChatState,
    type ArtifactEntry,
    type Attachment,
    type AuthLoginMode,
    type AuthUiState,
    type BuiltinModalKind,
    type ChatMessage,
    type ChatState,
    type ChatToHostMessage,
    type ElicitationAction,
    type ExtensionSettingKey,
    type ExtensionSettings,
    type HostToChatMessage,
    type LoadableModalKind,
    type McpServer,
    type MessagePart,
    type ModalErrorAction,
    type NoticeAction,
    type PermissionOption,
    type PermissionRuleBucket,
    type PermissionsConfig,
    type PersistedWebviewState,
    type PluginEntry,
    type QueuedPrompt,
    type QuotaGroup,
    type RemoteControlStatus,
    type ToolDiff,
  } from "../../../src/types";
  import { getVsCodeApi } from "../vscode";
  import { imageToPngDataUrl } from "./clipboard";
  import AuthCard from "./AuthCard.svelte";
  import Composer from "./Composer.svelte";
  import {
    extractDroppedUris,
    hasDraggedFiles,
    nextDragDepthOnEnter,
    nextDragDepthOnOver,
    readFilesAsAttachments,
    shouldActivateDropOverlay,
    shouldClearDropOnLeave,
    shouldClearDropOnPointerMove,
  } from "./drop";
  import ElicitationCard from "./ElicitationCard.svelte";
  import { extractMessageImageRefs } from "./markdown";
  import Message from "./Message.svelte";
  import Modal from "./Modal.svelte";

  const vscode = getVsCodeApi<ChatToHostMessage, PersistedWebviewState>();
  const savedState = vscode.getState();

  const BUILTIN_ALIASES: Record<string, BuiltinModalKind | "new" | "login"> = {
    permissions: "permissions",
    mcp: "mcp",
    plugin: "plugins",
    plugins: "plugins",
    model: "models",
    models: "models",
    usage: "usage",
    quota: "usage",
    settings: "settings",
    config: "settings",
    remote: "remote",
    "remote-control": "remote",
    artifact: "artifact",
    artifacts: "artifact",
    help: "help",
    new: "new",
    clear: "new",
    login: "login",
    auth: "login",
  };

  function emptyState(): ChatState {
    return {
      sessionId: "",
      title: "",
      cwd: "",
      messages: [],
      queued: [],
      running: false,
      configOptions: [],
      modes: [],
      currentModeId: "",
      commands: [],
    };
  }

  type ContextMenuState =
    | { kind: "file"; path: string; x: number; y: number }
    | { kind: "link"; url: string; x: number; y: number }
    | { kind: "image"; src: string; filePath?: string; x: number; y: number }
    | { kind: "selection"; text: string; x: number; y: number }
    | {
        kind: "composer";
        hasSelection: boolean;
        cut: () => void;
        copy: () => void;
        paste: () => void;
        selectAll: () => void;
        x: number;
        y: number;
      };

  let chat = $state<ChatState>(emptyState());
  let authState = $state<AuthUiState>({ status: "idle" });
  let initialized = $state(false);
  let draft = $state(savedState?.draft ?? "");
  let attachments = $state<Attachment[]>([]);
  let errorBanner = $state<string | null>(null);
  let fileBanner = $state<{
    message: string;
    path: string;
    canOpenExternal?: boolean;
    canReveal?: boolean;
  } | null>(null);
  let contextMenu = $state<ContextMenuState | null>(null);
  let fileMenuEl = $state<HTMLDivElement | null>(null);
  let pendingPaste: ((text: string) => void) | null = null;
  let draggingFiles = $state(false);
  let dragDepth = 0;
  let localDragActive = false;
  let focusTick = $state(0);

  function clearDropOverlay(): void {
    dragDepth = 0;
    draggingFiles = false;
  }
  let userScrolledUp = $state(false);
  let loadingOlder = $state(false);
  let hasScrolledAwayFromTop = false;
  let olderRequestSessionId: string | null = null;
  let streamEl = $state<HTMLElement | null>(null);
  let activeModal = $state<BuiltinModalKind | null>(null);
  let modalLoading = $state(false);
  let modalError = $state<string | null>(null);
  let modalErrorAction = $state<ModalErrorAction | null>(null);
  let permissionsData = $state<PermissionsConfig | null>(null);
  let mcpData = $state<{ servers: McpServer[]; configPath: string } | null>(null);
  let pluginsData = $state<PluginEntry[] | null>(null);
  let usageData = $state<QuotaGroup[] | null>(null);
  let settingsData = $state<{
    settings: ExtensionSettings;
    settingsPath: string;
    mcpConfigPath: string;
  } | null>(null);
  let remoteData = $state<RemoteControlStatus | null>(null);
  let artifactsData = $state<{
    sessionId: string;
    dir: string;
    items: ArtifactEntry[];
  } | null>(null);
  let resolvedImages = $state<
    Record<string, { dataUrl?: string; error?: string; version?: string }>
  >({});
  const inFlightImages = new Set<string>();
  const pendingRevalidate = new Set<string>();
  let imageCacheEpoch = 0;
  let previewImage = $state<{
    src: string;
    alt: string;
    filePath?: string;
    localSrc?: string;
  } | null>(null);
  let imageCopied = $state(false);
  let imageCopiedTimer: number | null = null;
  let clientSeq = 0;
  const revealLabel = $derived(chat.revealLabel ?? "Reveal in folder");
  const remainingOlderCount = $derived(
    Math.max(
      0,
      (chat.totalMessages ?? chat.messages.length) - chat.messages.length,
    ),
  );

  interface PendingDelta {
    kind: "text" | "thought";
    messageId: string;
    delta: string;
    timestamp?: number;
  }

  let pendingDeltas: PendingDelta[] = [];
  let deltaRafId: number | null = null;
  let scrollRafId: number | null = null;

  function clearPendingDeltas(): void {
    if (deltaRafId !== null) {
      cancelAnimationFrame(deltaRafId);
      deltaRafId = null;
    }
    pendingDeltas = [];
  }

  function flushPendingDeltas(): void {
    if (deltaRafId !== null) {
      cancelAnimationFrame(deltaRafId);
      deltaRafId = null;
    }
    if (pendingDeltas.length === 0) {
      return;
    }
    const batch = pendingDeltas;
    pendingDeltas = [];
    for (const entry of batch) {
      const target = ensureAssistantMessage(entry.messageId);
      if (entry.kind === "text") {
        appendPartText(target, "text", entry.delta, entry.timestamp);
        target.text += entry.delta;
      } else {
        appendPartText(target, "thought", entry.delta, entry.timestamp);
        target.thoughts = (target.thoughts ?? "") + entry.delta;
      }
      target.streaming = true;
    }
    chat.running = true;
  }

  function enqueueDelta(
    kind: "text" | "thought",
    messageId: string,
    delta: string,
    timestamp?: number,
  ): void {
    if (!delta) {
      return;
    }
    const last = pendingDeltas[pendingDeltas.length - 1];
    if (last && last.kind === kind && last.messageId === messageId) {
      last.delta += delta;
    } else {
      pendingDeltas.push({ kind, messageId, delta, timestamp });
    }
    if (deltaRafId === null) {
      deltaRafId = requestAnimationFrame(() => {
        deltaRafId = null;
        flushPendingDeltas();
      });
    }
  }

  function collectMountedImageSrcs(): Set<string> {
    const active = new Set<string>();
    for (const msg of chat.messages) {
      if (msg.role !== "assistant") {
        continue;
      }
      let refs;
      if (msg.parts && msg.parts.length > 0) {
        const texts: string[] = [];
        for (const p of msg.parts) {
          if (p.type === "text" && p.text) {
            texts.push(p.text);
          }
        }
        refs = extractMessageImageRefs(texts);
      } else if (msg.text) {
        refs = extractMessageImageRefs([msg.text]);
      } else {
        continue;
      }
      for (const src of refs.embedded) {
        active.add(src);
      }
      for (const src of refs.linked) {
        active.add(src);
      }
    }
    if (previewImage?.localSrc) {
      active.add(previewImage.localSrc);
    }
    return active;
  }

  function nextClientId(): string {
    clientSeq += 1;
    return `q-${Date.now()}-${clientSeq}`;
  }

  function hasAssistantContent(msg: ChatMessage): boolean {
    return (
      Boolean(msg.text) ||
      Boolean(msg.thoughts) ||
      Boolean(msg.tools && msg.tools.length > 0) ||
      Boolean(msg.images && msg.images.length > 0)
    );
  }

  function ensureAssistantMessage(messageId: string): ChatMessage {
    const existing = chat.messages.find((m) => m.id === messageId);
    if (existing) {
      return existing;
    }
    const created: ChatMessage = {
      id: messageId,
      role: "assistant",
      text: "",
      parts: [],
      timestamp: Date.now(),
      streaming: true,
    };
    chat.messages = [...chat.messages, created];
    return chat.messages[chat.messages.length - 1];
  }

  function ensureParts(target: ChatMessage): MessagePart[] {
    if (!target.parts) {
      const parts: MessagePart[] = [];
      if (target.thoughts) {
        parts.push({ type: "thought", text: target.thoughts });
      }
      if (target.tools?.length) {
        for (const tool of target.tools) {
          parts.push({ type: "tool", toolCallId: tool.id });
        }
      }
      if (target.text) {
        parts.push({ type: "text", text: target.text });
      }
      target.parts = parts;
    }
    return target.parts;
  }

  function freezeOpenThought(target: ChatMessage, now = Date.now()): void {
    const parts = target.parts;
    if (!parts || parts.length === 0) {
      return;
    }
    const last = parts[parts.length - 1];
    if (
      last.type === "thought" &&
      last.startedAt !== undefined &&
      last.durationMs === undefined
    ) {
      last.durationMs = Math.max(0, now - last.startedAt);
    }
  }

  function appendPartText(
    target: ChatMessage,
    type: "text" | "thought",
    delta: string,
    timestamp?: number,
  ): void {
    if (!delta) {
      return;
    }
    if (type === "text") {
      freezeOpenThought(target, timestamp ?? Date.now());
    }
    const parts = ensureParts(target);
    const last = parts[parts.length - 1];
    if (type === "thought") {
      if (last && last.type === "thought" && last.durationMs === undefined) {
        last.text += delta;
      } else {
        parts.push({
          type: "thought",
          text: delta,
          startedAt: timestamp ?? Date.now(),
        });
      }
    } else if (last && last.type === "text") {
      last.text += delta;
    } else {
      parts.push({ type: "text", text: delta });
    }
  }

  function appendPartTool(
    target: ChatMessage,
    toolCallId: string,
    timestamp?: number,
  ): void {
    if (!toolCallId) {
      return;
    }
    const parts = ensureParts(target);
    if (!parts.some((p) => p.type === "tool" && p.toolCallId === toolCallId)) {
      freezeOpenThought(target, timestamp ?? Date.now());
      parts.push({ type: "tool", toolCallId });
    }
  }

  function handleHostMessage(event: MessageEvent<HostToChatMessage>): void {
    const msg = event.data;
    if (!msg || typeof msg !== "object" || !("type" in msg)) {
      return;
    }
    switch (msg.type) {
      case "init":
      case "state": {
        const isSessionChange = msg.state.sessionId !== chat.sessionId;
        if (msg.type === "init") {
          clearPendingDeltas();
          loadingOlder = false;
          olderRequestSessionId = null;
          hasScrolledAwayFromTop = false;
          imageCacheEpoch += 1;
          resolvedImages = {};
          inFlightImages.clear();
          pendingRevalidate.clear();
          if (isSessionChange) {
            userScrolledUp = false;
            fileBanner = null;
            contextMenu = null;
            pendingPaste = null;
            artifactsData = null;
          }
        } else {
          flushPendingDeltas();
          if (isSessionChange) {
            loadingOlder = false;
            olderRequestSessionId = null;
            userScrolledUp = false;
            hasScrolledAwayFromTop = false;
          }
        }
        reconcileChatState(chat, msg.state);
        initialized = true;
        errorBanner = msg.state.error ?? null;
        break;
      }
      case "olderMessages": {
        flushPendingDeltas();
        if (olderRequestSessionId && olderRequestSessionId !== chat.sessionId) {
          loadingOlder = false;
          olderRequestSessionId = null;
          break;
        }
        olderRequestSessionId = null;
        const container = streamEl;
        const prevScrollHeight = container?.scrollHeight ?? 0;
        const prevScrollTop = container?.scrollTop ?? 0;

        const existingIds = new Set(chat.messages.map((m) => m.id));
        const uniqueOlder = msg.messages.filter((m) => !existingIds.has(m.id));
        userScrolledUp = true;
        cancelScheduledScroll();
        if (uniqueOlder.length > 0) {
          chat.messages = [...uniqueOlder, ...chat.messages];
        }
        chat.hasOlderMessages = msg.hasOlderMessages;
        chat.totalMessages = msg.totalMessages;
        loadingOlder = false;

        if (container && uniqueOlder.length > 0) {
          void tick().then(() => {
            if (streamEl !== container) {
              return;
            }
            const delta = container.scrollHeight - prevScrollHeight;
            container.scrollTop = Math.max(0, prevScrollTop + delta);
            if (container.scrollTop > 0) {
              hasScrolledAwayFromTop = true;
            }
          });
        }
        break;
      }
      case "streamDelta": {
        enqueueDelta(
          "text",
          msg.messageId,
          msg.delta,
          msg.timestamp ?? Date.now(),
        );
        break;
      }
      case "thoughtDelta": {
        enqueueDelta(
          "thought",
          msg.messageId,
          msg.delta,
          msg.timestamp ?? Date.now(),
        );
        break;
      }
      case "toolUpdate": {
        flushPendingDeltas();
        const target = ensureAssistantMessage(msg.messageId);
        appendPartTool(target, msg.tool.id, msg.timestamp ?? Date.now());
        const tools = target.tools ? [...target.tools] : [];
        const idx = tools.findIndex((t) => t.id === msg.tool.id);
        if (idx >= 0) {
          tools[idx] = msg.tool;
        } else {
          tools.push(msg.tool);
        }
        target.tools = tools;
        break;
      }
      case "permissionRequest":
        chat.pendingPermission = msg.prompt;
        break;
      case "permissionResolved":
        if (chat.pendingPermission?.requestId === msg.requestId) {
          chat.pendingPermission = undefined;
        }
        break;
      case "elicitationRequest":
        chat.pendingElicitation = msg.prompt;
        break;
      case "elicitationResolved":
        if (chat.pendingElicitation?.requestId === msg.requestId) {
          chat.pendingElicitation = undefined;
        }
        break;
      case "selectionChanged":
        chat.selection = msg.selection ?? undefined;
        break;
      case "attachmentAdded": {
        const existingIds = new Set(attachments.map((a) => a.id));
        const next = msg.attachments.filter((a) => !existingIds.has(a.id));
        if (next.length > 0) {
          attachments = [...attachments, ...next];
        }
        break;
      }
      case "commandsUpdated":
        chat.commands = msg.commands;
        break;
      case "configUpdated":
        chat.configOptions = msg.configOptions;
        if (msg.modes !== undefined) {
          chat.modes = msg.modes;
        }
        if (msg.currentModeId !== undefined) {
          chat.currentModeId = msg.currentModeId;
        }
        break;
      case "usageUpdated":
        chat.usage = msg.usage;
        break;
      case "focusComposer":
        focusTick += 1;
        break;
      case "error":
        errorBanner = msg.message;
        break;
      case "fileError":
        fileBanner = {
          message: msg.message,
          path: msg.path,
          canOpenExternal: msg.canOpenExternal,
          canReveal: msg.canReveal,
        };
        break;
      case "turnDone": {
        flushPendingDeltas();
        chat.running = false;
        const now = Date.now();
        for (const m of chat.messages) {
          if (m.streaming) {
            freezeOpenThought(m, now);
            m.streaming = false;
          }
        }
        if (msg.usage && msg.messageId) {
          const target = chat.messages.find((m) => m.id === msg.messageId);
          if (target) {
            target.turnUsage = msg.usage;
          }
        }
        const mountedSrcs = collectMountedImageSrcs();
        for (const src of new Set([
          ...Object.keys(resolvedImages),
          ...inFlightImages,
        ])) {
          if (mountedSrcs.has(src)) {
            handleResolveImage(src, true);
          }
        }
        break;
      }
      case "modalData": {
        const data = msg.data;
        switch (data.kind) {
          case "permissions":
            permissionsData = data.permissions;
            break;
          case "mcp":
            mcpData = { servers: data.servers, configPath: data.configPath };
            break;
          case "plugins":
            pluginsData = data.plugins;
            break;
          case "usage":
            usageData = data.groups;
            break;
          case "settings":
            settingsData = {
              settings: data.settings,
              settingsPath: data.settingsPath,
              mcpConfigPath: data.mcpConfigPath,
            };
            break;
          case "remote":
            remoteData = data.data;
            break;
          case "artifact":
            artifactsData = {
              sessionId: data.sessionId,
              dir: data.dir,
              items: data.items,
            };
            break;
        }
        if (activeModal === data.kind) {
          modalLoading = false;
          clearModalError();
        }
        break;
      }
      case "modalError":
        if (activeModal === msg.kind) {
          modalLoading = false;
          modalError = msg.message;
          modalErrorAction = msg.action ?? null;
        }
        break;
      case "imageResolved": {
        if (msg.epoch !== undefined && msg.epoch !== imageCacheEpoch) {
          break;
        }
        inFlightImages.delete(msg.src);
        if (!msg.unchanged) {
          resolvedImages = {
            ...resolvedImages,
            [msg.src]: {
              dataUrl: msg.dataUrl,
              error: msg.error,
              version: msg.version,
            },
          };
        }
        if (pendingRevalidate.delete(msg.src)) {
          handleResolveImage(msg.src, true);
        }
        break;
      }
      case "clipboardText":
        if (pendingPaste) {
          const insert = pendingPaste;
          pendingPaste = null;
          insert(msg.text);
        }
        break;
      case "imageCopied":
        if (msg.ok && previewImage) {
          resetImageCopied();
          imageCopied = true;
          imageCopiedTimer = window.setTimeout(() => {
            imageCopied = false;
            imageCopiedTimer = null;
          }, 1500);
        }
        break;
      case "authState":
        authState = msg.auth;
        break;
    }
  }

  $effect(() => {
    window.addEventListener("message", handleHostMessage);
    vscode.postMessage({ type: "ready" });
    return () => {
      window.removeEventListener("message", handleHostMessage);
      clearPendingDeltas();
      cancelScheduledScroll();
    };
  });

  $effect(() => {
    const isUnsentNew =
      chat.messages.length === 0 && chat.title === "New Session";
    const hasRealSession =
      Boolean(chat.sessionId) &&
      !chat.sessionId.startsWith("pending-") &&
      !isUnsentNew;
    const next: PersistedWebviewState = {
      sessionId: initialized
        ? hasRealSession
          ? chat.sessionId
          : undefined
        : savedState?.sessionId,
      title: initialized
        ? hasRealSession
          ? chat.title || undefined
          : undefined
        : savedState?.title,
      cwd: (initialized ? chat.cwd : savedState?.cwd) || undefined,
      draft: draft || undefined,
    };
    vscode.setState(next);
  });

  $effect(() => {
    function handleLocalDragStart(): void {
      localDragActive = true;
      clearDropOverlay();
    }
    function resetDrag(): void {
      localDragActive = false;
      clearDropOverlay();
    }
    function handleVisibilityChange(): void {
      if (document.hidden) {
        localDragActive = false;
        clearDropOverlay();
      }
    }
    function handlePointerDown(): void {
      localDragActive = false;
      if (draggingFiles) {
        clearDropOverlay();
      }
    }
    function handlePointerMove(event: PointerEvent | MouseEvent): void {
      if (event.buttons === 0 && localDragActive) {
        localDragActive = false;
      }
      if (shouldClearDropOnPointerMove(draggingFiles, event.buttons)) {
        clearDropOverlay();
      }
    }
    function handleDropEsc(event: KeyboardEvent): void {
      if (!draggingFiles || event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      clearDropOverlay();
    }
    window.addEventListener("keydown", handleDropEsc, true);
    window.addEventListener("dragstart", handleLocalDragStart, true);
    window.addEventListener("blur", resetDrag);
    window.addEventListener("dragend", resetDrag, true);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointermove", handlePointerMove, true);
    window.addEventListener("mousemove", handlePointerMove, true);
    return () => {
      window.removeEventListener("keydown", handleDropEsc, true);
      window.removeEventListener("dragstart", handleLocalDragStart, true);
      window.removeEventListener("blur", resetDrag);
      window.removeEventListener("dragend", resetDrag, true);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("mousemove", handlePointerMove, true);
    };
  });

  $effect(() => {
    function handlePreviewEsc(event: KeyboardEvent): void {
      if (event.key !== "Escape" || !previewImage) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      closePreview();
    }
    window.addEventListener("keydown", handlePreviewEsc, true);
    return () => {
      window.removeEventListener("keydown", handlePreviewEsc, true);
      resetImageCopied();
    };
  });

  $effect(() => {
    function handleGlobalCopy(event: KeyboardEvent): void {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.code !== "KeyC"
      ) {
        return;
      }
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") {
        return;
      }
      const selected = window.getSelection()?.toString() ?? "";
      if (!selected) {
        return;
      }
      event.preventDefault();
      handleCopy(selected);
    }
    window.addEventListener("keydown", handleGlobalCopy);
    return () => window.removeEventListener("keydown", handleGlobalCopy);
  });

  $effect(() => {
    const prompt = chat.pendingPermission;
    const elicitation = chat.pendingElicitation;
    if (!prompt && !elicitation) {
      return;
    }
    function handleEsc(event: KeyboardEvent): void {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        draggingFiles ||
        activeModal ||
        previewImage ||
        contextMenu
      ) {
        return;
      }
      event.preventDefault();
      if (prompt) {
        resolvePermission(prompt.requestId, undefined, true);
        return;
      }
      if (elicitation) {
        resolveElicitation(elicitation.requestId, "cancel");
      }
    }
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  });

  function withMenuCoords<T extends ContextMenuState>(
    menu: T,
    x: number,
    y: number
  ): T {
    return { ...menu, x, y };
  }

  $effect(() => {
    const menu = contextMenu;
    if (!menu) {
      return;
    }
    if (fileMenuEl) {
      const margin = 8;
      const rect = fileMenuEl.getBoundingClientRect();
      const clampedX = Math.max(
        margin,
        Math.min(menu.x, window.innerWidth - rect.width - margin)
      );
      const clampedY = Math.max(
        margin,
        Math.min(menu.y, window.innerHeight - rect.height - margin)
      );
      if (clampedX !== menu.x || clampedY !== menu.y) {
        contextMenu = withMenuCoords(menu, clampedX, clampedY);
      }
    }
    function handleKey(event: KeyboardEvent): void {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      contextMenu = null;
    }
    function handleOutside(event: Event): void {
      const target = event.target as Node | null;
      if (fileMenuEl && target && fileMenuEl.contains(target)) {
        return;
      }
      contextMenu = null;
    }
    function closeMenu(): void {
      contextMenu = null;
    }
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener("pointerdown", handleOutside, true);
    window.addEventListener("click", handleOutside, true);
    window.addEventListener("blur", closeMenu);
    window.addEventListener("scroll", closeMenu, true);
    return () => {
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener("pointerdown", handleOutside, true);
      window.removeEventListener("click", handleOutside, true);
      window.removeEventListener("blur", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
    };
  });

  function cancelScheduledScroll(): void {
    if (scrollRafId !== null) {
      cancelAnimationFrame(scrollRafId);
      scrollRafId = null;
    }
  }

  function scrollToBottomNow(): void {
    if (!streamEl) {
      return;
    }
    streamEl.scrollTop = streamEl.scrollHeight;
    if (streamEl.scrollTop > 0) {
      hasScrolledAwayFromTop = true;
    }
  }

  function scheduleScrollToBottom(): void {
    if (scrollRafId !== null) {
      return;
    }
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      if (!userScrolledUp) {
        scrollToBottomNow();
      }
    });
  }

  const scrollTrigger = $derived.by(() => {
    const last = chat.messages[chat.messages.length - 1];
    return [
      chat.messages.length,
      last?.text.length ?? 0,
      last?.thoughts?.length ?? 0,
      last?.tools?.length ?? 0,
      last?.parts?.length ?? 0,
      last?.images?.length ?? 0,
      chat.queued.length,
      chat.pendingPermission?.requestId ?? "",
      chat.pendingElicitation?.requestId ?? "",
    ].join(":");
  });

  $effect(() => {
    scrollTrigger;
    if (!userScrolledUp) {
      scheduleScrollToBottom();
    }
  });

  function requestOlderMessages(): void {
    if (!chat.hasOlderMessages || loadingOlder) {
      return;
    }
    loadingOlder = true;
    olderRequestSessionId = chat.sessionId;
    vscode.postMessage({
      type: "loadOlderMessages",
      beforeId: chat.messages[0]?.id,
      limit: 40,
    });
  }

  function handleScroll(): void {
    if (!streamEl) {
      return;
    }
    const distance =
      streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight;
    userScrolledUp = distance > 40;
    if (streamEl.scrollTop > 120) {
      hasScrolledAwayFromTop = true;
    }
    if (
      streamEl.scrollTop <= 120 &&
      hasScrolledAwayFromTop &&
      userScrolledUp &&
      chat.hasOlderMessages &&
      !loadingOlder
    ) {
      requestOlderMessages();
    }
  }

  function handleSend(text: string): void {
    flushPendingDeltas();
    const sentAttachments = [...attachments];
    const sentSelection = chat.selection;
    const clientId = nextClientId();
    errorBanner = null;

    try {
      vscode.postMessage({
        type: "send",
        text,
        attachments: sentAttachments,
        selection: sentSelection,
        clientId,
      });
    } catch (err) {
      errorBanner = err instanceof Error ? err.message : String(err);
      return;
    }

    attachments = [];

    if (chat.messages.some((m) => m.role === "notice" && m.action)) {
      chat.messages = chat.messages.map((m) =>
        m.role === "notice" && m.action ? { ...m, action: undefined } : m
      );
    }

    const shouldQueue =
      !chat.sessionId ||
      chat.sessionId.startsWith("pending-") ||
      chat.loading ||
      (chat.running && (chat.queueBehavior ?? "interrupt") === "queue");

    if (shouldQueue) {
      chat.queued = [
        ...chat.queued,
        {
          id: clientId,
          text,
          attachments: sentAttachments,
          selection: sentSelection,
        },
      ];
    } else {
      const now = Date.now();
      const prevMessages: ChatMessage[] = [];
      for (const m of chat.messages) {
        if (m.streaming) {
          if (m.role === "assistant" && !hasAssistantContent(m)) {
            continue;
          }
          prevMessages.push({ ...m, streaming: false });
        } else {
          prevMessages.push(m);
        }
      }
      userScrolledUp = false;
      chat.messages = [
        ...prevMessages,
        {
          id: `local-${now}-${clientSeq}`,
          role: "user",
          text,
          attachments: sentAttachments.length > 0 ? sentAttachments : undefined,
          selection: sentSelection,
          timestamp: now,
        },
        {
          id: `local-assistant-${now}-${clientSeq}`,
          role: "assistant",
          text: "",
          timestamp: now,
          streaming: true,
        },
      ];
      chat.running = true;
    }
  }

  function handleRemoveQueued(id: string): void {
    chat.queued = chat.queued.filter((entry) => entry.id !== id);
    vscode.postMessage({ type: "removeQueued", id });
  }

  function handleSendQueuedNow(id: string): void {
    chat.queued = chat.queued.filter((entry) => entry.id !== id);
    vscode.postMessage({ type: "sendQueuedNow", id });
  }

  function queuedLabel(entry: QueuedPrompt): string {
    const collapsed = entry.text.replace(/\s+/g, " ").trim();
    if (collapsed) {
      return collapsed;
    }
    if (entry.attachments.length === 1) {
      return entry.attachments[0].name;
    }
    if (entry.attachments.length > 1) {
      return `${entry.attachments.length} attachments`;
    }
    return "Empty message";
  }

  function handleCancel(): void {
    vscode.postMessage({ type: "cancel" });
  }

  function handlePickFiles(): void {
    vscode.postMessage({ type: "pickFiles" });
  }

  function handlePickImages(): void {
    vscode.postMessage({ type: "pickImages" });
  }

  function handleAddAttachments(items: Attachment[]): void {
    attachments = [...attachments, ...items];
  }

  function handleRemoveAttachment(id: string): void {
    attachments = attachments.filter((a) => a.id !== id);
  }

  function handleDismissSelection(): void {
    chat.selection = undefined;
    vscode.postMessage({ type: "dismissSelection" });
  }

  function handleOpenFile(path: string, line?: number): void {
    vscode.postMessage({ type: "openFile", path, line });
  }

  function handleOpenFileExternal(path: string): void {
    vscode.postMessage({ type: "openFileExternal", path });
  }

  function handleRevealFile(path: string): void {
    vscode.postMessage({ type: "revealFile", path });
  }

  function handleCopyFilePath(path: string): void {
    vscode.postMessage({ type: "copyFilePath", path });
  }

  function clampMenuPoint(x: number, y: number): { x: number; y: number } {
    const margin = 8;
    const maxX = Math.max(margin, window.innerWidth - 200 - margin);
    const maxY = Math.max(margin, window.innerHeight - 160 - margin);
    return {
      x: Math.max(margin, Math.min(x, maxX)),
      y: Math.max(margin, Math.min(y, maxY)),
    };
  }

  function openFileMenu(path: string, x: number, y: number): void {
    contextMenu = { kind: "file", path, ...clampMenuPoint(x, y) };
  }

  function openLinkMenu(url: string, x: number, y: number): void {
    contextMenu = { kind: "link", url, ...clampMenuPoint(x, y) };
  }

  function openImageMenu(
    src: string,
    filePath: string | undefined,
    x: number,
    y: number
  ): void {
    contextMenu = { kind: "image", src, filePath, ...clampMenuPoint(x, y) };
  }

  function openSelectionMenu(text: string, x: number, y: number): void {
    contextMenu = { kind: "selection", text, ...clampMenuPoint(x, y) };
  }

  function openComposerMenu(menu: {
    x: number;
    y: number;
    hasSelection: boolean;
    cut: () => void;
    copy: () => void;
    paste: () => void;
    selectAll: () => void;
  }): void {
    contextMenu = {
      kind: "composer",
      hasSelection: menu.hasSelection,
      cut: menu.cut,
      copy: menu.copy,
      paste: menu.paste,
      selectAll: menu.selectAll,
      ...clampMenuPoint(menu.x, menu.y),
    };
  }

  function menuAriaLabel(kind: ContextMenuState["kind"]): string {
    switch (kind) {
      case "file":
        return "File actions";
      case "link":
        return "Link actions";
      case "image":
        return "Image actions";
      case "selection":
        return "Selection actions";
      case "composer":
        return "Edit actions";
    }
  }

  function handleDragEnter(event: DragEvent): void {
    if (!shouldActivateDropOverlay(event.dataTransfer, localDragActive)) {
      return;
    }
    event.preventDefault();
    dragDepth = nextDragDepthOnEnter(dragDepth);
    draggingFiles = true;
  }

  function handleDragOver(event: DragEvent): void {
    if (!shouldActivateDropOverlay(event.dataTransfer, localDragActive)) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
    dragDepth = nextDragDepthOnOver(dragDepth);
    draggingFiles = true;
  }

  function handleDragLeave(event: DragEvent): void {
    if (!draggingFiles) {
      return;
    }
    event.preventDefault();
    if (shouldClearDropOnLeave(dragDepth, event.relatedTarget)) {
      clearDropOverlay();
      return;
    }
    dragDepth -= 1;
  }

  function handleDrop(event: DragEvent): void {
    const wasLocalDrag = localDragActive;
    localDragActive = false;
    clearDropOverlay();
    if (wasLocalDrag) {
      return;
    }
    const dt = event.dataTransfer;
    const hasFiles = hasDraggedFiles(dt);
    if (!hasFiles) {
      return;
    }
    event.preventDefault();
    const uris = extractDroppedUris(dt);
    if (uris.length > 0) {
      vscode.postMessage({ type: "attachUris", uris });
      return;
    }
    const files = Array.from(dt?.files ?? []);
    if (files.length > 0) {
      void readFilesAsAttachments(files).then((items) => {
        if (items.length > 0) {
          handleAddAttachments(items);
        }
      });
    }
  }

  function handleResolveImage(src: string, force = false): void {
    if (!src) {
      return;
    }
    if (inFlightImages.has(src)) {
      if (force) {
        pendingRevalidate.add(src);
      }
      return;
    }
    const existing = resolvedImages[src];
    if (!force && existing) {
      return;
    }
    inFlightImages.add(src);
    const version = force ? existing?.version : undefined;
    vscode.postMessage(
      version
        ? { type: "resolveImage", src, version, epoch: imageCacheEpoch }
        : { type: "resolveImage", src, epoch: imageCacheEpoch }
    );
  }

  function resetImageCopied(): void {
    imageCopied = false;
    if (imageCopiedTimer !== null) {
      window.clearTimeout(imageCopiedTimer);
      imageCopiedTimer = null;
    }
  }

  function handlePreviewImage(image: {
    src: string;
    alt: string;
    filePath?: string;
    localSrc?: string;
  }): void {
    resetImageCopied();
    previewImage = image;
    if (image.localSrc) {
      handleResolveImage(image.localSrc, true);
    }
  }

  function closePreview(): void {
    previewImage = null;
    resetImageCopied();
  }

  async function handleCopyImage(
    src: string,
    filePath?: string,
    localSrc?: string,
  ): Promise<void> {
    if (localSrc && resolvedImages[localSrc]?.error) {
      return;
    }
    if (!src) {
      if (filePath && !resolvedImages[filePath]?.error) {
        vscode.postMessage({ type: "copyImage", filePath });
      }
      return;
    }
    const dataUrl = await imageToPngDataUrl(src);
    if (dataUrl) {
      vscode.postMessage({
        type: "copyImage",
        dataUrl,
        ...(filePath ? { filePath } : {}),
      });
      return;
    }
    if (filePath && !resolvedImages[filePath]?.error) {
      vscode.postMessage({ type: "copyImage", filePath });
    }
  }

  function handleRequestPaste(insert: (text: string) => void): void {
    pendingPaste = insert;
    vscode.postMessage({ type: "readClipboard" });
  }

  function handleOpenDiff(diff: ToolDiff): void {
    vscode.postMessage({ type: "openDiff", diff });
  }

  function handleCopy(text: string): void {
    vscode.postMessage({ type: "copyText", text });
  }

  function handleNoticeAction(
    messageId: string,
    actionId: NoticeAction["id"],
  ): void {
    chat.messages = chat.messages.map((m) =>
      m.id === messageId ? { ...m, action: undefined } : m
    );
    vscode.postMessage({ type: "noticeAction", messageId, actionId });
  }

  function handleSetConfig(configId: string, value: string): void {
    chat.configOptions = chat.configOptions.map((opt) =>
      opt.id === configId ? { ...opt, currentValue: value } : opt
    );
    vscode.postMessage({ type: "setConfig", configId, value });
  }

  function handleSetMode(modeId: string): void {
    chat.currentModeId = modeId;
    vscode.postMessage({ type: "setMode", modeId });
  }

  function isLoadableModal(kind: BuiltinModalKind): kind is LoadableModalKind {
    return kind !== "models" && kind !== "help";
  }

  function clearModalError(): void {
    modalError = null;
    modalErrorAction = null;
  }

  function requestModalLoad(kind: LoadableModalKind): void {
    modalLoading = true;
    clearModalError();
    vscode.postMessage({ type: "loadModal", kind });
  }

  function openBuiltinCommand(raw: string): void {
    const key = raw.replace(/^\/+/, "").trim().toLowerCase();
    const target = BUILTIN_ALIASES[key];
    if (!target) {
      return;
    }
    if (target === "new") {
      activeModal = null;
      modalLoading = false;
      clearModalError();
      vscode.postMessage({ type: "newSession" });
      return;
    }
    if (target === "login") {
      activeModal = null;
      modalLoading = false;
      clearModalError();
      vscode.postMessage({ type: "send", text: "/login", attachments: [] });
      return;
    }
    activeModal = target;
    clearModalError();
    if (isLoadableModal(target)) {
      requestModalLoad(target);
    } else {
      modalLoading = false;
    }
  }

  function closeModal(): void {
    activeModal = null;
    modalLoading = false;
    clearModalError();
    focusTick += 1;
  }

  function refreshActiveModal(): void {
    if (activeModal && isLoadableModal(activeModal)) {
      requestModalLoad(activeModal);
    }
  }

  function handleAddPermissionRule(
    bucket: PermissionRuleBucket,
    rule: string
  ): void {
    vscode.postMessage({ type: "addPermissionRule", bucket, rule });
  }

  function handleRemovePermissionRule(
    bucket: PermissionRuleBucket,
    rule: string
  ): void {
    vscode.postMessage({ type: "removePermissionRule", bucket, rule });
  }

  function handleSetPermissionFlag(
    flag: "allowNonWorkspaceAccess" | "enableTerminalSandbox",
    value: boolean
  ): void {
    if (permissionsData) {
      permissionsData = { ...permissionsData, [flag]: value };
    }
    vscode.postMessage({ type: "setPermissionFlag", flag, value });
  }

  function handleToggleMcp(name: string, enabled: boolean): void {
    if (mcpData) {
      mcpData = {
        ...mcpData,
        servers: mcpData.servers.map((s) =>
          s.name === name ? { ...s, enabled } : s
        ),
      };
    }
    vscode.postMessage({ type: "toggleMcp", name, enabled });
  }

  function handleAddMcp(
    name: string,
    transport: "stdio" | "http",
    target: string,
    args: string[]
  ): void {
    vscode.postMessage({ type: "addMcp", name, transport, target, args });
  }

  function handleRemoveMcp(name: string): void {
    vscode.postMessage({ type: "removeMcp", name });
  }

  function handleTogglePlugin(name: string, enabled: boolean): void {
    if (pluginsData) {
      pluginsData = pluginsData.map((p) =>
        p.name === name ? { ...p, enabled } : p
      );
    }
    vscode.postMessage({ type: "togglePlugin", name, enabled });
  }

  function handleUpdateSetting(
    key: ExtensionSettingKey,
    value: string | boolean
  ): void {
    if (settingsData) {
      settingsData = {
        ...settingsData,
        settings: { ...settingsData.settings, [key]: value },
      };
    }
    vscode.postMessage({ type: "updateSetting", key, value });
  }

  function handleOpenVsCodeSettings(): void {
    vscode.postMessage({ type: "openVsCodeSettings" });
  }

  function handleReloadWindow(): void {
    vscode.postMessage({ type: "reloadWindow" });
  }

  function handleRestartServer(): void {
    vscode.postMessage({ type: "restartServer" });
  }

  function handleStartRemote(name?: string, sessionOnly?: boolean): void {
    modalLoading = true;
    clearModalError();
    vscode.postMessage({ type: "startRemote", name, sessionOnly });
  }

  function handleRestartRemote(): void {
    modalLoading = true;
    clearModalError();
    vscode.postMessage({ type: "restartRemote" });
  }

  function handleStopRemote(): void {
    modalLoading = true;
    clearModalError();
    vscode.postMessage({ type: "stopRemote" });
  }

  function handleOpenUrl(url: string): void {
    vscode.postMessage({ type: "openUrl", url });
  }

  function handleStartLogin(mode: AuthLoginMode): void {
    vscode.postMessage({ type: "startLogin", mode });
  }

  function handleSubmitAuthCode(code: string): void {
    vscode.postMessage({ type: "submitAuthCode", code });
  }

  function handleCancelLogin(): void {
    vscode.postMessage({ type: "cancelLogin" });
  }

  function handleCheckAuthStatus(): void {
    vscode.postMessage({ type: "checkAuthStatus" });
  }

  function handleOpenArtifact(
    filePath: string,
    mode: "preview" | "source"
  ): void {
    vscode.postMessage({ type: "openArtifact", path: filePath, mode });
    closeModal();
  }

  function resolvePermission(
    requestId: string,
    optionId?: string,
    cancelled?: boolean,
    alwaysAllow?: boolean
  ): void {
    chat.pendingPermission = undefined;
    vscode.postMessage({
      type: "resolvePermission",
      requestId,
      optionId,
      cancelled: cancelled || undefined,
      alwaysAllow: alwaysAllow || undefined,
    });
  }

  function resolveElicitation(
    requestId: string,
    action: ElicitationAction,
    content?: Record<string, unknown>,
  ): void {
    chat.pendingElicitation = undefined;
    vscode.postMessage({
      type: "resolveElicitation",
      requestId,
      action,
      content,
    });
  }

  function isAllowOption(option: PermissionOption): boolean {
    return option.kind.toLowerCase().includes("allow");
  }

  function permissionButtonClass(option: PermissionOption): string {
    const kind = option.kind.toLowerCase();
    if (kind.includes("allow_once") || kind === "allow") {
      return "btn btn-primary perm-btn";
    }
    if (kind.includes("reject") || kind.includes("deny")) {
      return "btn btn-danger perm-btn";
    }
    return "btn perm-btn";
  }
</script>

<div
  class="chat-shell"
  role="region"
  aria-label="Chat"
  ondragenter={handleDragEnter}
  ondragover={handleDragOver}
  ondragleave={handleDragLeave}
  ondrop={handleDrop}
>
  {#if chat.messages.length > 0 && chat.title}
    <header class="chat-head">
      <span class="chat-title" title={chat.title}>{chat.title}</span>
      <button
        type="button"
        class="icon-btn"
        title="New session"
        aria-label="New session"
        onclick={() => vscode.postMessage({ type: "newSession" })}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path
            d="M8 3.5v9M3.5 8h9"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </header>
  {/if}

  {#if authState.status !== "idle" && chat.messages.length === 0}
    <main class="empty-state">
      <div class="auth-empty-wrap">
        <AuthCard
          auth={authState}
          onStartLogin={handleStartLogin}
          onSubmitCode={handleSubmitAuthCode}
          onCancelLogin={handleCancelLogin}
          onCheckStatus={handleCheckAuthStatus}
          onOpenUrl={handleOpenUrl}
        />
      </div>
    </main>
  {:else if chat.loading && chat.messages.length === 0}
    <main class="loading-state" role="status" aria-label="Loading conversation">
      <div class="loading-inner">
        <div class="skel-row skel-user">
          <div class="skel-bar skel-bubble-lg"></div>
        </div>
        <div class="skel-group">
          <div class="skel-bar" style="width: 92%"></div>
          <div class="skel-bar" style="width: 78%"></div>
          <div class="skel-bar" style="width: 54%"></div>
        </div>
        <div class="skel-row skel-user">
          <div class="skel-bar skel-bubble-sm"></div>
        </div>
        <div class="skel-group">
          <div class="skel-bar" style="width: 84%"></div>
          <div class="skel-bar" style="width: 62%"></div>
        </div>
        <div class="loading-status">
          <span class="loading-spinner" aria-hidden="true"></span>
          <span>Loading conversation…</span>
        </div>
      </div>
    </main>
  {:else if chat.messages.length === 0}
    <main class="empty-state">
      <div class="empty-inner">
        <svg
          class="brand-mark"
          width="28"
          height="28"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M12 2.5C12.7 8.1 15.9 11.3 21.5 12C15.9 12.7 12.7 15.9 12 21.5C11.3 15.9 8.1 12.7 2.5 12C8.1 11.3 11.3 8.1 12 2.5Z"
            fill="currentColor"
          />
        </svg>
        <h1 class="brand-name">Agy Code</h1>
        <p class="brand-hint">
          Press <kbd>Shift</kbd> + <kbd>Tab</kbd> to switch modes
        </p>
      </div>
    </main>
  {:else}
    <div class="stream-wrap">
      <main class="stream" bind:this={streamEl} onscroll={handleScroll}>
        <div class="stream-inner">
          {#if chat.hasOlderMessages}
            <div class="older-messages-bar">
              <button
                type="button"
                class="older-messages-btn"
                disabled={loadingOlder}
                aria-busy={loadingOlder}
                onclick={requestOlderMessages}
              >
                {#if loadingOlder}
                  <span class="loading-spinner" aria-hidden="true"></span>
                  <span>Loading earlier messages...</span>
                {:else if remainingOlderCount > 0}
                  <span>Show earlier messages ({remainingOlderCount})</span>
                {:else}
                  <span>Show earlier messages</span>
                {/if}
              </button>
            </div>
          {/if}
          {#each chat.messages as msg (msg.id)}
            <Message
              message={msg}
              {resolvedImages}
              onResolveImage={handleResolveImage}
              onPreviewImage={handlePreviewImage}
              onOpenFile={handleOpenFile}
              onFileContextMenu={openFileMenu}
              onLinkContextMenu={openLinkMenu}
              onImageContextMenu={openImageMenu}
              onSelectionContextMenu={openSelectionMenu}
              onOpenDiff={handleOpenDiff}
              onCopy={handleCopy}
              onNoticeAction={handleNoticeAction}
            />
          {/each}
        </div>
      </main>

      {#if userScrolledUp}
        <button
          type="button"
          class="scroll-bottom"
          aria-label="Scroll to bottom"
          onclick={() => {
            userScrolledUp = false;
            cancelScheduledScroll();
            scrollToBottomNow();
          }}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path
              d="M8 3.5v9M4.5 9 8 12.5 11.5 9"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      {/if}
    </div>
  {/if}

  {#if fileBanner}
    {@const fb = fileBanner}
    <div class="banner-wrap">
      <div class="error-banner file-banner" role="alert">
        <span class="error-text">{fb.message}</span>
        <div class="file-banner-actions">
          {#if fb.canOpenExternal}
            <button
              type="button"
              class="file-banner-btn"
              onclick={() => {
                handleOpenFileExternal(fb.path);
                fileBanner = null;
              }}
            >
              Open externally
            </button>
          {/if}
          {#if fb.canReveal}
            <button
              type="button"
              class="file-banner-btn"
              onclick={() => {
                handleRevealFile(fb.path);
                fileBanner = null;
              }}
            >
              {revealLabel}
            </button>
          {/if}
          <button
            type="button"
            class="icon-btn"
            aria-label="Dismiss file error"
            onclick={() => (fileBanner = null)}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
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
    </div>
  {/if}

  {#if errorBanner}
    <div class="banner-wrap">
      <div class="error-banner" role="alert">
        <span class="error-text">{errorBanner}</span>
        <button
          type="button"
          class="icon-btn"
          aria-label="Dismiss error"
          onclick={() => (errorBanner = null)}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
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
  {/if}

  {#if chat.pendingPermission}
    {@const perm = chat.pendingPermission}
    {@const showAlwaysAllow = Boolean(
      perm.alwaysAllowRule &&
        !perm.options.some((o) => o.kind === "allow_always")
    )}
    {@const allowOption =
      perm.options.find(
        (o) => o.kind === "allow_once" || o.kind === "allow_always"
      ) ?? perm.options[0]}
    {@const allowOptions = perm.options.filter(isAllowOption)}
    {@const otherOptions = perm.options.filter((o) => !isAllowOption(o))}
    <div class="banner-wrap">
      <section class="perm-card" aria-label="Permission request">
        <div class="perm-head">
          <div class="perm-title-row">
            <svg
              class="perm-icon"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M8 1.8 2.8 4v3.8c0 3.2 2.2 5.6 5.2 6.4 3-.8 5.2-3.2 5.2-6.4V4L8 1.8Z"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linejoin="round"
              />
            </svg>
            <span class="perm-title">{perm.title}</span>
          </div>
          <button
            type="button"
            class="icon-btn"
            title="Cancel (Esc)"
            aria-label="Cancel permission request"
            onclick={() => resolvePermission(perm.requestId, undefined, true)}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
              <path
                d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
              />
            </svg>
          </button>
        </div>

        {#if perm.detail}
          <pre class="perm-detail">{perm.detail}</pre>
        {/if}

        <div class="perm-actions">
          {#each allowOptions as option (option.optionId)}
            <button
              type="button"
              class={permissionButtonClass(option)}
              onclick={() => resolvePermission(perm.requestId, option.optionId)}
            >
              {option.name}
            </button>
          {/each}
          {#if showAlwaysAllow && perm.alwaysAllowRule}
            <button
              type="button"
              class="btn perm-btn perm-btn-always"
              title={`Always allow ${perm.alwaysAllowRule.pattern}`}
              onclick={() =>
                resolvePermission(
                  perm.requestId,
                  allowOption?.optionId,
                  false,
                  true
                )}
            >
              Always allow
            </button>
          {/if}
          {#each otherOptions as option (option.optionId)}
            <button
              type="button"
              class={permissionButtonClass(option)}
              onclick={() => resolvePermission(perm.requestId, option.optionId)}
            >
              {option.name}
            </button>
          {/each}
        </div>
      </section>
    </div>
  {/if}

  {#if chat.pendingElicitation}
    {#key chat.pendingElicitation.requestId}
      <div class="banner-wrap">
        <ElicitationCard
          prompt={chat.pendingElicitation}
          onResolve={resolveElicitation}
        />
      </div>
    {/key}
  {/if}

  {#if chat.queued.length > 0}
    <div class="banner-wrap">
      <div class="queued-list" aria-label="Queued messages">
        {#each chat.queued as entry (entry.id)}
          <div class="queued-row">
            <span class="queued-badge">
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.5" />
                <path
                  d="M8 5v3.2l2.2 1.3"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
              <span>Queued</span>
            </span>
            <span class="queued-text" title={queuedLabel(entry)}>
              {queuedLabel(entry)}
            </span>
            {#if entry.attachments.length > 0 && entry.text.trim()}
              <span class="queued-att">+{entry.attachments.length}</span>
            {/if}
            <div class="queued-actions">
              <button
                type="button"
                class="queued-send-btn"
                title="Send now"
                onclick={() => handleSendQueuedNow(entry.id)}
              >
                Send now
              </button>
              <button
                type="button"
                class="queued-remove"
                title="Remove queued message"
                aria-label="Remove queued message"
                onclick={() => handleRemoveQueued(entry.id)}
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
    </div>
  {/if}

  {#if authState.status !== "idle" && chat.messages.length > 0}
    <div class="banner-wrap">
      <AuthCard
        auth={authState}
        onStartLogin={handleStartLogin}
        onSubmitCode={handleSubmitAuthCode}
        onCancelLogin={handleCancelLogin}
        onCheckStatus={handleCheckAuthStatus}
        onOpenUrl={handleOpenUrl}
      />
    </div>
  {/if}

  <Composer
    running={chat.running}
    hasPendingCard={Boolean(chat.pendingElicitation || chat.pendingPermission)}
    configOptions={chat.configOptions}
    modes={chat.modes}
    currentModeId={chat.currentModeId}
    commands={chat.commands}
    usage={chat.usage}
    selection={chat.selection}
    {attachments}
    {focusTick}
    bind:draft
    onSend={handleSend}
    onCancel={handleCancel}
    onPickFiles={handlePickFiles}
    onPickImages={handlePickImages}
    onAddAttachments={handleAddAttachments}
    onRemoveAttachment={handleRemoveAttachment}
    onDismissSelection={handleDismissSelection}
    onOpenFile={handleOpenFile}
    onSetConfig={handleSetConfig}
    onSetMode={handleSetMode}
    onBuiltinCommand={openBuiltinCommand}
    onCopy={handleCopy}
    onRequestPaste={handleRequestPaste}
    onContextMenu={openComposerMenu}
  />

  {#if activeModal}
    <Modal
      kind={activeModal}
      loading={modalLoading}
      error={modalError}
      errorAction={modalErrorAction}
      modes={chat.modes}
      currentModeId={chat.currentModeId}
      configOptions={chat.configOptions}
      commands={chat.commands}
      usage={chat.usage}
      permissions={permissionsData}
      mcp={mcpData}
      plugins={pluginsData}
      usageGroups={usageData}
      settings={settingsData}
      remote={remoteData}
      artifacts={artifactsData}
      onClose={closeModal}
      onRefresh={refreshActiveModal}
      onOpenBuiltin={openBuiltinCommand}
      onOpenFile={handleOpenFile}
      onOpenArtifact={handleOpenArtifact}
      onOpenVsCodeSettings={handleOpenVsCodeSettings}
      onReloadWindow={handleReloadWindow}
      onRestartServer={handleRestartServer}
      onStartRemote={handleStartRemote}
      onRestartRemote={handleRestartRemote}
      onStopRemote={handleStopRemote}
      onOpenUrl={handleOpenUrl}
      onCopy={handleCopy}
      onSetMode={handleSetMode}
      onSetConfig={handleSetConfig}
      onAddPermissionRule={handleAddPermissionRule}
      onRemovePermissionRule={handleRemovePermissionRule}
      onSetPermissionFlag={handleSetPermissionFlag}
      onToggleMcp={handleToggleMcp}
      onAddMcp={handleAddMcp}
      onRemoveMcp={handleRemoveMcp}
      onTogglePlugin={handleTogglePlugin}
      onUpdateSetting={handleUpdateSetting}
    />
  {/if}

  {#if previewImage}
    {@const img = previewImage}
    {@const localEntry = img.localSrc ? resolvedImages[img.localSrc] : undefined}
    {@const imgError = localEntry?.error}
    {@const imgSrc = imgError ? "" : (localEntry?.dataUrl ?? img.src)}
    <div class="lightbox-backdrop">
      <button
        type="button"
        class="lightbox-hit"
        tabindex="-1"
        aria-label="Close image preview"
        onclick={closePreview}
      ></button>
      <div
        class="lightbox"
        role="dialog"
        aria-modal="true"
        aria-label={img.alt || "Image preview"}
        tabindex="-1"
      >
        <div class="lightbox-bar">
          <span class="lightbox-caption" title={img.alt || img.filePath || ""}>
            {img.alt || img.filePath || "Image"}
          </span>
          <div class="lightbox-actions">
            {#if !imgError}
              <button
                type="button"
                class="btn lightbox-btn"
                onclick={() => void handleCopyImage(imgSrc, img.filePath, img.localSrc)}
              >
                {imageCopied ? "Copied" : "Copy image"}
              </button>
            {/if}
            {#if img.filePath}
              <button
                type="button"
                class="btn"
                onclick={() => handleOpenFile(img.filePath!)}
              >
                Open in editor
              </button>
            {/if}
            <button
              type="button"
              class="icon-btn"
              title="Close (Esc)"
              aria-label="Close preview"
              onclick={closePreview}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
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
        <div class="lightbox-stage">
          {#if imgError}
            <div class="lightbox-error" role="alert">{imgError}</div>
          {:else}
            <img src={imgSrc} alt={img.alt} />
          {/if}
        </div>
      </div>
    </div>
  {/if}

  {#if contextMenu}
    {@const menu = contextMenu}
    <div
      class="file-menu"
      role="menu"
      aria-label={menuAriaLabel(menu.kind)}
      style={`left: ${menu.x}px; top: ${menu.y}px;`}
      bind:this={fileMenuEl}
    >
      {#if menu.kind === "file"}
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          onclick={() => {
            const path = menu.path;
            contextMenu = null;
            handleOpenFile(path);
          }}
        >
          Open in VS Code
        </button>
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          onclick={() => {
            const path = menu.path;
            contextMenu = null;
            handleOpenFileExternal(path);
          }}
        >
          Open externally
        </button>
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          onclick={() => {
            const path = menu.path;
            contextMenu = null;
            handleRevealFile(path);
          }}
        >
          {revealLabel}
        </button>
        <div class="popover-sep file-menu-sep"></div>
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          onclick={() => {
            const path = menu.path;
            contextMenu = null;
            handleCopyFilePath(path);
          }}
        >
          Copy path
        </button>
      {:else if menu.kind === "link"}
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          onclick={() => {
            const url = menu.url;
            contextMenu = null;
            handleOpenUrl(url);
          }}
        >
          Open link
        </button>
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          onclick={() => {
            const url = menu.url;
            contextMenu = null;
            handleCopy(url);
          }}
        >
          Copy link
        </button>
      {:else if menu.kind === "image"}
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          onclick={() => {
            const { src, filePath } = menu;
            contextMenu = null;
            void handleCopyImage(src, filePath);
          }}
        >
          Copy image
        </button>
        {#if menu.filePath}
          {@const imgPath = menu.filePath}
          <div class="popover-sep file-menu-sep"></div>
          <button
            type="button"
            class="popover-item file-menu-item"
            role="menuitem"
            onclick={() => {
              const path = imgPath;
              contextMenu = null;
              handleOpenFile(path);
            }}
          >
            Open in editor
          </button>
          <button
            type="button"
            class="popover-item file-menu-item"
            role="menuitem"
            onclick={() => {
              const path = imgPath;
              contextMenu = null;
              handleRevealFile(path);
            }}
          >
            {revealLabel}
          </button>
          <button
            type="button"
            class="popover-item file-menu-item"
            role="menuitem"
            onclick={() => {
              const path = imgPath;
              contextMenu = null;
              handleCopyFilePath(path);
            }}
          >
            Copy path
          </button>
        {:else if /^https?:/i.test(menu.src)}
          <div class="popover-sep file-menu-sep"></div>
          <button
            type="button"
            class="popover-item file-menu-item"
            role="menuitem"
            onclick={() => {
              const url = menu.src;
              contextMenu = null;
              handleOpenUrl(url);
            }}
          >
            Open link
          </button>
          <button
            type="button"
            class="popover-item file-menu-item"
            role="menuitem"
            onclick={() => {
              const url = menu.src;
              contextMenu = null;
              handleCopy(url);
            }}
          >
            Copy link
          </button>
        {/if}
      {:else if menu.kind === "selection"}
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          onclick={() => {
            const text = menu.text;
            contextMenu = null;
            handleCopy(text);
          }}
        >
          Copy
        </button>
      {:else if menu.kind === "composer"}
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          disabled={!menu.hasSelection}
          onclick={() => {
            const action = menu.cut;
            contextMenu = null;
            action();
          }}
        >
          Cut
        </button>
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          disabled={!menu.hasSelection}
          onclick={() => {
            const action = menu.copy;
            contextMenu = null;
            action();
          }}
        >
          Copy
        </button>
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          onclick={() => {
            const action = menu.paste;
            contextMenu = null;
            action();
          }}
        >
          Paste
        </button>
        <div class="popover-sep file-menu-sep"></div>
        <button
          type="button"
          class="popover-item file-menu-item"
          role="menuitem"
          onclick={() => {
            const action = menu.selectAll;
            contextMenu = null;
            action();
          }}
        >
          Select all
        </button>
      {/if}
    </div>
  {/if}

  {#if draggingFiles}
    <div class="drop-overlay" aria-hidden="true">
      <div class="drop-pill">
        <span class="drop-pill-label">Drop files to attach</span>
        <span class="drop-pill-hint">Esc to dismiss</span>
      </div>
    </div>
  {/if}
</div>

<style>
  .chat-shell {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    width: 100%;
    background: var(--agy-bg);
    overflow: hidden;
  }

  .chat-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 34px;
    padding: 0 10px 0 14px;
    border-bottom: 1px solid var(--agy-border);
    flex-shrink: 0;
  }

  .chat-title {
    font-size: 12px;
    font-weight: 500;
    color: var(--agy-fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .loading-state {
    flex: 1;
    min-height: 0;
    width: 100%;
    overflow: hidden;
    padding: 20px 0;
  }

  .loading-inner {
    width: var(--agy-chat-width);
    margin-inline: auto;
    padding: 0 14px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .skel-row {
    display: flex;
  }

  .skel-user {
    justify-content: flex-end;
  }

  .skel-group {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .skel-bar {
    height: 12px;
    border-radius: var(--agy-r-sm);
    background-color: var(--agy-surface-2);
    background-image: linear-gradient(
      90deg,
      var(--agy-surface-2) 0%,
      color-mix(in srgb, var(--agy-fg) 8%, var(--agy-surface-2)) 50%,
      var(--agy-surface-2) 100%
    );
    background-size: 200% 100%;
    animation: agy-skel-shimmer 1.6s ease-in-out infinite;
  }

  .skel-bubble-lg {
    width: 58%;
    height: 34px;
    border-radius: 8px;
  }

  .skel-bubble-sm {
    width: 36%;
    height: 28px;
    border-radius: 8px;
  }

  .loading-status {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding-top: 4px;
    font-size: 12px;
    color: var(--agy-fg-muted);
  }

  .loading-spinner {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 1.5px solid var(--agy-border-strong);
    border-top-color: var(--agy-fg-muted);
    animation: agy-spin 0.8s linear infinite;
    flex-shrink: 0;
  }

  .empty-state {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px 0 40px;
    min-height: 0;
  }

  .empty-inner {
    width: var(--agy-chat-width);
    margin-inline: auto;
    padding: 0 14px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 8px;
  }

  .auth-empty-wrap {
    width: min(var(--agy-chat-width), 460px);
    margin-inline: auto;
    padding: 0 14px;
  }

  .brand-mark {
    color: var(--agy-fg-muted);
  }

  .brand-name {
    font-size: 15px;
    font-weight: 500;
    letter-spacing: -0.01em;
    color: var(--agy-fg);
  }

  .brand-hint {
    font-size: 12px;
    line-height: 1.5;
    color: var(--agy-fg-subtle);
  }

  .brand-hint kbd {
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

  .stream-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .stream {
    flex: 1;
    min-height: 0;
    width: 100%;
    overflow-y: auto;
    padding: 16px 0 0;
  }

  .stream-inner {
    width: var(--agy-chat-width);
    margin-inline: auto;
    padding: 0 14px 36px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .older-messages-bar {
    display: flex;
    justify-content: center;
    padding: 2px 0 4px;
  }

  .older-messages-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 5px 12px;
    border-radius: 999px;
    border: 1px solid var(--agy-border);
    background: var(--agy-surface, var(--agy-surface-1));
    color: var(--agy-fg-muted);
    font-size: 12px;
    line-height: 1.3;
    cursor: pointer;
    transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
  }

  .older-messages-btn:hover:not(:disabled) {
    background: var(--agy-surface-2);
    border-color: var(--agy-border-strong);
    color: var(--agy-fg);
  }

  .older-messages-btn:disabled {
    cursor: default;
    opacity: 0.75;
  }

  .scroll-bottom {
    position: absolute;
    bottom: 10px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 10;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 999px;
    background: var(--agy-menu-bg);
    border: 1px solid var(--agy-border);
    color: var(--agy-fg-muted);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.22);
    transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
  }

  .scroll-bottom:hover {
    background: var(--agy-surface-2);
    border-color: var(--agy-border-strong);
    color: var(--agy-fg);
  }

  .banner-wrap {
    width: var(--agy-composer-width);
    margin-inline: auto;
    padding: 0 14px 4px;
  }

  .error-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px 6px 10px;
    border-radius: 8px;
    border: 1px solid color-mix(in srgb, var(--agy-danger) 35%, transparent);
    background: color-mix(in srgb, var(--agy-danger) 8%, transparent);
    color: var(--agy-danger);
    font-size: 12px;
  }

  .error-text {
    word-break: break-word;
    min-width: 0;
  }

  .file-banner {
    flex-wrap: wrap;
  }

  .file-banner-actions {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    margin-left: auto;
    flex-shrink: 0;
  }

  .file-banner-btn {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    border-radius: var(--agy-r-sm);
    border: 1px solid color-mix(in srgb, var(--agy-danger) 35%, transparent);
    background: var(--agy-surface-1);
    color: var(--agy-fg);
    font-size: 11.5px;
    font-weight: 500;
    transition: background 120ms ease, border-color 120ms ease;
  }

  .file-banner-btn:hover {
    background: var(--agy-surface-hover);
    border-color: var(--agy-border-strong);
  }

  .file-menu {
    position: fixed;
    z-index: 55;
    min-width: 184px;
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    border-radius: var(--agy-r-md);
    background: var(--agy-menu-bg);
    border: 1px solid var(--agy-border);
    box-shadow: var(--agy-shadow, 0 8px 24px rgba(0, 0, 0, 0.24), 0 1px 4px rgba(0, 0, 0, 0.12));
  }

  .file-menu-item:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .file-menu-item:disabled:hover {
    background: transparent;
  }

  .drop-overlay {
    position: absolute;
    inset: 8px;
    z-index: 50;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--agy-r-lg);
    border: 1.5px dashed var(--agy-border-focus);
    background: color-mix(in srgb, var(--agy-bg) 82%, transparent);
    pointer-events: none;
  }

  .drop-pill {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 8px 16px;
    border-radius: 999px;
    background: var(--agy-menu-bg);
    border: 1px solid var(--agy-border-strong);
    color: var(--agy-fg);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.2);
  }

  .drop-pill-label {
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1.3;
  }

  .drop-pill-hint {
    font-size: 11px;
    font-weight: 400;
    line-height: 1.25;
    color: var(--agy-fg-subtle);
  }

  .perm-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
  }

  .perm-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .perm-title-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    color: var(--agy-fg);
    font-size: 12.5px;
    font-weight: 500;
  }

  .perm-icon {
    flex-shrink: 0;
    color: var(--agy-fg-muted);
  }

  .perm-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .perm-detail {
    font-family: var(--agy-mono);
    font-size: 11.5px;
    line-height: 1.45;
    padding: 6px 8px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-2);
    border: 1px solid var(--agy-border);
    color: var(--agy-fg-muted);
    max-height: 140px;
    overflow-y: auto;
    overflow-x: hidden;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .perm-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }

  .perm-btn-always {
    background: var(--agy-surface-2);
    border-color: var(--agy-border-strong);
    color: var(--agy-fg);
  }

  .perm-btn-always:hover:not(:disabled) {
    background: var(--agy-surface-active);
    border-color: var(--agy-fg-subtle);
  }

  .queued-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .queued-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    height: 28px;
    padding: 0 4px 0 8px;
    border-radius: var(--agy-r-md);
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
    font-size: 12px;
  }

  .queued-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: var(--agy-r-sm);
    background: var(--agy-surface-2);
    color: var(--agy-fg-subtle);
    font-size: 11px;
    font-weight: 500;
    flex-shrink: 0;
  }

  .queued-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--agy-fg);
  }

  .queued-att {
    font-size: 11px;
    font-family: var(--agy-mono);
    color: var(--agy-fg-subtle);
    flex-shrink: 0;
  }

  .queued-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .queued-send-btn {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 7px;
    border-radius: var(--agy-r-sm);
    border: 1px solid var(--agy-border);
    background: var(--agy-surface-2);
    color: var(--agy-fg-muted);
    font-size: 11px;
    font-weight: 500;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background 100ms ease, border-color 100ms ease, color 100ms ease;
  }

  .queued-send-btn:hover {
    background: var(--agy-surface-active);
    border-color: var(--agy-border-strong);
    color: var(--agy-fg);
  }

  .queued-remove {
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

  .queued-remove:hover {
    background: var(--agy-surface-hover);
    color: var(--agy-fg);
  }

  .lightbox-backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(0, 0, 0, 0.72);
    animation: agy-fade-in 120ms ease;
  }

  .lightbox-hit {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    cursor: zoom-out;
  }

  .lightbox {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    max-width: min(92vw, 1100px);
    max-height: 90vh;
    border-radius: var(--agy-r-lg);
    background: var(--agy-menu-bg);
    border: 1px solid var(--agy-border-strong);
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
    overflow: hidden;
  }

  .lightbox-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 38px;
    padding: 6px 8px 6px 12px;
    border-bottom: 1px solid var(--agy-border);
  }

  .lightbox-caption {
    font-size: 12px;
    font-weight: 500;
    color: var(--agy-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .lightbox-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .lightbox-stage {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
    min-height: 0;
    overflow: auto;
    background: var(--agy-bg);
  }

  .lightbox-stage img {
    display: block;
    max-width: 100%;
    max-height: calc(90vh - 66px);
    width: auto;
    height: auto;
    border-radius: var(--agy-r-sm);
    object-fit: contain;
  }

  .lightbox-error {
    padding: 20px 24px;
    font-size: 12px;
    color: var(--agy-danger);
    text-align: center;
    max-width: 420px;
    word-break: break-word;
  }

  @keyframes agy-fade-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  @keyframes agy-skel-shimmer {
    0% {
      background-position: 100% 0;
    }
    100% {
      background-position: -100% 0;
    }
  }

  @keyframes agy-spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .skel-bar,
    .loading-spinner {
      animation: none;
    }
  }
</style>
