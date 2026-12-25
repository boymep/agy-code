import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Readable, Writable } from "node:stream";
import { normalizeElicitationSchema } from "./elicitation";
import {
  formatSpawnError,
  needsWindowsShell,
  normalizeAcpCwd,
  resolveAgyBinary,
} from "./proxy";
import { maskSensitiveText } from "./redact";
import type {
  AuthMethod,
  ConfigChoice,
  ConfigOption,
  ElicitationResult,
  ElicitationSchema,
  ModeOption,
  PermissionOption,
  ServerStatus,
  SessionSummary,
} from "./types";

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | {
      type: "resource";
      resource: { uri: string; mimeType?: string; text: string };
    };

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export class AcpRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(`${message} (code ${code})`);
    this.name = "AcpRpcError";
    this.code = code;
    this.data = data;
  }
}

const AUTH_REQUIRED_RE =
  /(?:\(code -32000\)|authentication required|not signed in|unauthenticated|agy login)/i;

export function isAuthRequiredError(err: unknown): boolean {
  if (err instanceof AcpRpcError && err.code === -32000) {
    return true;
  }
  if (
    err &&
    typeof err === "object" &&
    "code" in err &&
    (err as { code?: unknown }).code === -32000
  ) {
    return true;
  }
  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err &&
            typeof err === "object" &&
            "message" in err &&
            typeof (err as { message?: unknown }).message === "string"
          ? (err as { message: string }).message
          : "";
  return AUTH_REQUIRED_RE.test(message);
}

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcError;
}

export interface AcpSessionUpdateEvent {
  sessionId: string;
  update: Record<string, unknown>;
}

export type PermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export interface AcpPermissionRequest {
  requestId: string;
  sessionId: string;
  toolCallId?: string;
  title: string;
  detail?: string;
  options: PermissionOption[];
  resolve: (outcome: PermissionOutcome) => void;
}

export interface AcpElicitationRequest {
  requestId: string;
  sessionId: string;
  toolCallId?: string;
  mode: string;
  message: string;
  requestedSchema: ElicitationSchema;
  resolve: (result: ElicitationResult) => void;
}

export interface SessionConfigState {
  sessionId: string;
  configOptions: ConfigOption[];
  modes: ModeOption[];
  currentModeId: string;
}

export interface AcpTransport {
  input: Readable;
  output: Writable;
  stderr?: Readable;
  onExit?: (cb: (code: number | null, signal: NodeJS.Signals | null) => void) => void;
  close: () => void;
}

export interface AcpClientOptions {
  binaryPath?: string;
  getBinaryPath?: () => string;
  getEnv?: () => NodeJS.ProcessEnv;
  createTransport?: () => AcpTransport;
  log?: (line: string) => void;
  requestTimeoutMs?: number;
  shouldMaskSensitive?: () => boolean;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const LOAD_TIMEOUT_MS = 60_000;
const MAX_DROPPED_LINE_LOG = 200;

export function parseJsonRpcLine(line: string): JsonRpcMessage | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as JsonRpcMessage;
  } catch {
    return null;
  }
}

export function normalizeConfigOptions(raw: unknown): ConfigOption[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: ConfigOption[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    const id = asString(obj.id);
    if (!id) {
      continue;
    }
    result.push({
      id,
      name: asString(obj.name) ?? id,
      category: asString(obj.category),
      description: asString(obj.description),
      type: asString(obj.type),
      currentValue: asString(obj.currentValue) ?? "",
      options: flattenConfigChoices(obj.options),
    });
  }
  return result;
}

export function normalizeModes(raw: unknown): {
  modes: ModeOption[];
  currentModeId: string;
} {
  if (!raw || typeof raw !== "object") {
    return { modes: [], currentModeId: "" };
  }
  const obj = raw as Record<string, unknown>;
  const list = Array.isArray(obj.availableModes) ? obj.availableModes : [];
  const modes: ModeOption[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const item = entry as Record<string, unknown>;
    const id = asString(item.id);
    if (!id) {
      continue;
    }
    modes.push({
      id,
      name: asString(item.name) ?? id,
      description: asString(item.description),
    });
  }
  return {
    modes,
    currentModeId: asString(obj.currentModeId) ?? modes[0]?.id ?? "",
  };
}

function flattenConfigChoices(raw: unknown): ConfigChoice[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const choices: ConfigChoice[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    if (Array.isArray(obj.options)) {
      choices.push(...flattenConfigChoices(obj.options));
      continue;
    }
    const value = asString(obj.value);
    if (value === undefined) {
      continue;
    }
    choices.push({
      value,
      name: asString(obj.name) ?? value,
      description: asString(obj.description),
    });
  }
  return choices;
}

function normalizeModelsFallback(raw: unknown): ConfigOption | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const list = Array.isArray(obj.availableModels) ? obj.availableModels : [];
  const options: ConfigChoice[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const item = entry as Record<string, unknown>;
    const value = asString(item.modelId) ?? asString(item.id);
    if (!value) {
      continue;
    }
    options.push({
      value,
      name: asString(item.name) ?? value,
      description: asString(item.description),
    });
  }
  if (options.length === 0) {
    return undefined;
  }
  return {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: asString(obj.currentModelId) ?? options[0].value,
    options,
  };
}

function normalizeSessionResponse(
  sessionId: string,
  raw: unknown,
): SessionConfigState {
  const obj =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const configOptions = normalizeConfigOptions(obj.configOptions);
  const hasModelConfig = configOptions.some(
    (opt) => opt.category === "model" || opt.id === "model",
  );
  if (!hasModelConfig) {
    const modelOption = normalizeModelsFallback(obj.models);
    if (modelOption) {
      configOptions.unshift(modelOption);
    }
  }
  const { modes, currentModeId } = normalizeModes(obj.modes);
  return {
    sessionId: asString(obj.sessionId) ?? sessionId,
    configOptions,
    modes,
    currentModeId,
  };
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function formatDetail(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatElicitationResult(outcome: ElicitationResult): ElicitationResult {
  if (outcome.action === "accept") {
    return { action: "accept", content: outcome.content ?? {} };
  }
  return { action: outcome.action };
}

function normalizeAuthMethods(raw: unknown): AuthMethod[] {
  if (!raw || typeof raw !== "object") {
    return [];
  }
  const list = (raw as Record<string, unknown>).authMethods;
  if (!Array.isArray(list)) {
    return [];
  }
  const methods: AuthMethod[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    const id = asString(obj.id);
    if (!id) {
      continue;
    }
    methods.push({
      id,
      name: asString(obj.name),
      description: asString(obj.description),
    });
  }
  return methods;
}

export class AcpClient {
  private readonly options: AcpClientOptions;
  private readonly timeoutMs: number;
  private transport?: AcpTransport;
  private startPromise?: Promise<void>;
  private status: ServerStatus = "idle";
  private authMethods: AuthMethod[] = [];
  private nextId = 1;
  private generation = 0;
  private buffer = "";
  private stopping = false;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly updateListeners = new Set<(e: AcpSessionUpdateEvent) => void>();
  private readonly permissionListeners = new Set<(req: AcpPermissionRequest) => void>();
  private readonly elicitationListeners = new Set<(req: AcpElicitationRequest) => void>();
  private readonly statusListeners = new Set<(status: ServerStatus, message?: string) => void>();
  private readonly pendingServerCancels = new Set<() => void>();

  constructor(options: AcpClientOptions = {}) {
    this.options = options;
    this.timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  getStatus(): ServerStatus {
    return this.status;
  }

  getAuthMethods(): AuthMethod[] {
    return [...this.authMethods];
  }

  onUpdate(listener: (event: AcpSessionUpdateEvent) => void): () => void {
    this.updateListeners.add(listener);
    return () => this.updateListeners.delete(listener);
  }

  onPermission(listener: (request: AcpPermissionRequest) => void): () => void {
    this.permissionListeners.add(listener);
    return () => this.permissionListeners.delete(listener);
  }

  onElicitation(listener: (request: AcpElicitationRequest) => void): () => void {
    this.elicitationListeners.add(listener);
    return () => this.elicitationListeners.delete(listener);
  }

  onStatus(listener: (status: ServerStatus, message?: string) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  async ensureStarted(): Promise<void> {
    if (this.transport && this.status === "ready") {
      return;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    const promise = this.startInternal();
    this.startPromise = promise;
    try {
      await promise;
    } finally {
      if (this.startPromise === promise) {
        this.startPromise = undefined;
      }
    }
  }

  async restart(): Promise<void> {
    this.stop(false);
    this.startPromise = undefined;
    await this.ensureStarted();
  }

  dispose(): void {
    this.stop(false);
  }

  async listSessions(cwd: string): Promise<SessionSummary[]> {
    await this.ensureStarted();
    const res = await this.request("session/list", { cwd });
    const obj =
      res && typeof res === "object" ? (res as Record<string, unknown>) : {};
    const list = Array.isArray(obj.sessions) ? obj.sessions : [];
    const sessions: SessionSummary[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const item = entry as Record<string, unknown>;
      const sessionId = asString(item.sessionId);
      if (!sessionId) {
        continue;
      }
      sessions.push({
        sessionId,
        cwd: normalizeAcpCwd(asString(item.cwd) ?? ""),
        title: asString(item.title) ?? "Untitled",
        updatedAt: asString(item.updatedAt) ?? "",
      });
    }
    return sessions;
  }

  async newSession(cwd: string): Promise<SessionConfigState> {
    await this.ensureStarted();
    const res = await this.request("session/new", { cwd, mcpServers: [] });
    return normalizeSessionResponse("", res);
  }

  async loadSession(sessionId: string, cwd: string): Promise<SessionConfigState> {
    await this.ensureStarted();
    try {
      const res = await this.request(
        "session/load",
        { sessionId, cwd, mcpServers: [] },
        LOAD_TIMEOUT_MS,
      );
      return normalizeSessionResponse(sessionId, res);
    } catch (loadErr) {
      this.options.log?.(
        `session/load failed for ${sessionId}, trying session/resume: ${
          loadErr instanceof Error ? loadErr.message : String(loadErr)
        }`,
      );
      const res = await this.request(
        "session/resume",
        { sessionId, cwd, mcpServers: [] },
        LOAD_TIMEOUT_MS,
      );
      return normalizeSessionResponse(sessionId, res);
    }
  }

  async prompt(
    sessionId: string,
    prompt: ContentBlock[],
  ): Promise<{ stopReason?: string }> {
    await this.ensureStarted();
    const res = await this.request(
      "session/prompt",
      { sessionId, prompt },
      0,
    );
    const obj =
      res && typeof res === "object" ? (res as Record<string, unknown>) : {};
    return { stopReason: asString(obj.stopReason) };
  }

  cancel(sessionId: string): void {
    if (!this.transport) {
      return;
    }
    this.writeMessage({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId },
    });
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.ensureStarted();
    await this.request("session/set_mode", { sessionId, modeId });
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<ConfigOption[]> {
    await this.ensureStarted();
    const res = await this.request("session/set_config_option", {
      sessionId,
      configId,
      value,
    });
    const obj =
      res && typeof res === "object" ? (res as Record<string, unknown>) : {};
    return normalizeConfigOptions(obj.configOptions);
  }

  private async startInternal(): Promise<void> {
    const gen = this.generation;
    this.stopping = false;
    this.setStatus("starting");

    let transport: AcpTransport;
    try {
      transport = this.options.createTransport
        ? this.options.createTransport()
        : this.spawnTransport();
    } catch (err) {
      if (this.generation !== gen || this.stopping) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.setStatus("error", message);
      throw err;
    }

    if (this.generation !== gen || this.stopping) {
      transport.close();
      return;
    }

    this.transport = transport;
    this.buffer = "";

    transport.input.setEncoding("utf8");
    transport.input.on("data", (chunk: string | Buffer) => {
      if (this.transport !== transport) {
        return;
      }
      this.onData(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
    });

    transport.stderr?.setEncoding("utf8");
    transport.stderr?.on("data", (chunk: string | Buffer) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) {
          this.options.log?.(`[stderr] ${line}`);
        }
      }
    });

    transport.onExit?.((code, signal) => {
      if (this.transport !== transport) {
        return;
      }
      const wasStopping = this.stopping;
      const reason = `ACP process exited (code=${code ?? "null"}, signal=${signal ?? "null"})`;
      this.options.log?.(reason);
      this.cleanupTransport(new Error(reason));
      if (!wasStopping) {
        this.setStatus("error", reason);
      }
    });

    try {
      const initResult = await this.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: true,
          elicitation: { form: {} },
        },
      });
      if (this.generation !== gen || this.stopping || this.transport !== transport) {
        transport.close();
        return;
      }
      this.authMethods = normalizeAuthMethods(initResult);
      this.setStatus("ready");
    } catch (err) {
      if (this.generation !== gen || this.stopping || this.transport !== transport) {
        transport.close();
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.stop(true, message);
      throw err;
    }
  }

  private spawnTransport(): AcpTransport {
    const binary = resolveAgyBinary(
      this.options.getBinaryPath?.() ?? this.options.binaryPath,
    );
    const env = this.options.getEnv ? this.options.getEnv() : process.env;
    this.options.log?.(`Starting ACP server: ${binary} acp --stdio`);

    const child = spawn(binary, ["acp", "--stdio"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: needsWindowsShell(binary),
    });

    const transport: AcpTransport = {
      input: child.stdout,
      output: child.stdin,
      stderr: child.stderr,
      onExit: (cb) => {
        child.on("exit", cb);
      },
      close: () => {
        if (!child.killed) {
          child.kill();
        }
      },
    };

    child.on("error", (err) => {
      if (this.transport !== transport) {
        return;
      }
      const message = formatSpawnError(err, binary);
      this.options.log?.(`ACP spawn error: ${message}`);
      this.cleanupTransport(new Error(message));
      if (!this.stopping) {
        this.setStatus("error", message);
      }
    });

    return transport;
  }

  private stop(isError: boolean, errorMessage?: string): void {
    this.generation += 1;
    this.stopping = true;
    this.startPromise = undefined;
    const transport = this.transport;
    this.cleanupTransport(new Error(errorMessage ?? "ACP client stopped"));
    transport?.close();
    this.setStatus(isError ? "error" : "idle", errorMessage);
  }

  private cleanupTransport(err: Error): void {
    this.transport = undefined;
    this.buffer = "";
    for (const [, entry] of this.pending) {
      if (entry.timer) {
        clearTimeout(entry.timer);
      }
      entry.reject(err);
    }
    this.pending.clear();
    const cancels = Array.from(this.pendingServerCancels);
    this.pendingServerCancels.clear();
    for (const cancel of cancels) {
      cancel();
    }
  }

  private setStatus(status: ServerStatus, message?: string): void {
    this.status = status;
    for (const listener of this.statusListeners) {
      listener(status, message);
    }
  }

  private request(
    method: string,
    params: unknown,
    timeoutMs: number = this.timeoutMs,
  ): Promise<unknown> {
    if (!this.transport) {
      return Promise.reject(new Error("ACP transport is not connected"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const entry: PendingRequest = { resolve, reject };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`ACP request timed out: ${method}`));
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      this.writeMessage({ jsonrpc: "2.0", id, method, params });
    });
  }

  private writeMessage(message: JsonRpcMessage): void {
    this.writeMessageTo(this.transport, message);
  }

  private writeMessageTo(
    transport: AcpTransport | undefined,
    message: JsonRpcMessage,
  ): void {
    if (!transport || this.transport !== transport) {
      return;
    }
    transport.output.write(`${JSON.stringify(message)}\n`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      const message = parseJsonRpcLine(line);
      if (message) {
        this.handleMessage(message);
      } else {
        const cleaned = line.replace(/[\s\p{Cc}]+/gu, " ").trim();
        if (cleaned) {
          const preview =
            cleaned.length > MAX_DROPPED_LINE_LOG
              ? `${cleaned.slice(0, MAX_DROPPED_LINE_LOG)}…`
              : cleaned;
          this.options.log?.(`[stdout] Ignored non-JSON line: ${preview}`);
        }
      }
      newlineIndex = this.buffer.indexOf("\n");
    }
  }

  private handleMessage(message: JsonRpcMessage): void {
    if (message.method && message.id !== undefined) {
      void this.handleServerRequest(message.id, message.method, message.params);
      return;
    }
    if (message.method) {
      this.handleNotification(message.method, message.params);
      return;
    }
    if (message.id !== undefined) {
      const numericId =
        typeof message.id === "number" ? message.id : Number(message.id);
      const entry = this.pending.get(numericId);
      if (!entry) {
        return;
      }
      this.pending.delete(numericId);
      if (entry.timer) {
        clearTimeout(entry.timer);
      }
      if (message.error) {
        entry.reject(
          new AcpRpcError(
            message.error.code,
            message.error.message,
            message.error.data,
          ),
        );
      } else {
        entry.resolve(message.result);
      }
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== "session/update" || !params || typeof params !== "object") {
      return;
    }
    const obj = params as Record<string, unknown>;
    const sessionId = asString(obj.sessionId);
    const update = obj.update;
    if (!sessionId || !update || typeof update !== "object") {
      return;
    }
    const event: AcpSessionUpdateEvent = {
      sessionId,
      update: update as Record<string, unknown>,
    };
    for (const listener of this.updateListeners) {
      listener(event);
    }
  }

  private async handleServerRequest(
    id: string | number,
    method: string,
    params: unknown,
  ): Promise<void> {
    const obj =
      params && typeof params === "object"
        ? (params as Record<string, unknown>)
        : {};

    if (method === "session/request_permission") {
      await this.handlePermissionRequest(id, obj);
      return;
    }

    if (method === "elicitation/create") {
      await this.handleElicitationRequest(id, obj);
      return;
    }

    if (method === "fs/read_text_file") {
      await this.handleReadFile(id, obj);
      return;
    }

    if (method === "fs/write_text_file") {
      await this.handleWriteFile(id, obj);
      return;
    }

    this.writeMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }

  private async handlePermissionRequest(
    id: string | number,
    params: Record<string, unknown>,
  ): Promise<void> {
    const transport = this.transport;
    const sessionId = asString(params.sessionId) ?? "";
    const toolCall =
      params.toolCall && typeof params.toolCall === "object"
        ? (params.toolCall as Record<string, unknown>)
        : undefined;
    const rawOptions = Array.isArray(params.options) ? params.options : [];
    const options: PermissionOption[] = [];
    for (const entry of rawOptions) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const item = entry as Record<string, unknown>;
      const optionId = asString(item.optionId);
      if (!optionId) {
        continue;
      }
      options.push({
        optionId,
        name: asString(item.name) ?? optionId,
        kind: asString(item.kind) ?? "allow_once",
      });
    }

    if (this.permissionListeners.size === 0) {
      this.writeMessageTo(transport, {
        jsonrpc: "2.0",
        id,
        result: { outcome: { outcome: "cancelled" } },
      });
      return;
    }

    let settled = false;
    const outcome = await new Promise<PermissionOutcome>((resolve) => {
      const cancelOnClose = () => {
        finish({ outcome: "cancelled" });
      };
      const finish = (value: PermissionOutcome) => {
        if (settled) {
          return;
        }
        settled = true;
        this.pendingServerCancels.delete(cancelOnClose);
        resolve(value);
      };
      this.pendingServerCancels.add(cancelOnClose);
      const request: AcpPermissionRequest = {
        requestId: String(id),
        sessionId,
        toolCallId: asString(toolCall?.toolCallId) ?? asString(params.toolCallId),
        title:
          asString(toolCall?.title) ??
          asString(params.title) ??
          "Permission required",
        detail:
          formatDetail(toolCall?.rawInput) ?? asString(params.description),
        options,
        resolve: finish,
      };
      for (const listener of this.permissionListeners) {
        listener(request);
      }
    });

    if (!transport || this.transport !== transport) {
      return;
    }
    this.writeMessageTo(transport, {
      jsonrpc: "2.0",
      id,
      result: { outcome },
    });
  }

  private async handleElicitationRequest(
    id: string | number,
    params: Record<string, unknown>,
  ): Promise<void> {
    const transport = this.transport;
    const mode = asString(params.mode) ?? "form";
    if (mode !== "form") {
      this.writeMessageTo(transport, {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32602,
          message: `Unsupported elicitation mode: ${mode}`,
        },
      });
      return;
    }

    if (this.elicitationListeners.size === 0) {
      this.writeMessageTo(transport, {
        jsonrpc: "2.0",
        id,
        result: { action: "cancel" },
      });
      return;
    }

    const sessionId = asString(params.sessionId) ?? "";
    const toolCallId = asString(params.toolCallId);
    const message = asString(params.message) ?? "Input requested";
    const requestedSchema = normalizeElicitationSchema(params.requestedSchema);

    let settled = false;
    const outcome = await new Promise<ElicitationResult>((resolve) => {
      const cancelOnClose = () => {
        finish({ action: "cancel" });
      };
      const finish = (value: ElicitationResult) => {
        if (settled) {
          return;
        }
        settled = true;
        this.pendingServerCancels.delete(cancelOnClose);
        resolve(value);
      };
      this.pendingServerCancels.add(cancelOnClose);
      const request: AcpElicitationRequest = {
        requestId: String(id),
        sessionId,
        toolCallId,
        mode,
        message,
        requestedSchema,
        resolve: finish,
      };
      for (const listener of this.elicitationListeners) {
        listener(request);
      }
    });

    if (!transport || this.transport !== transport) {
      return;
    }
    this.writeMessageTo(transport, {
      jsonrpc: "2.0",
      id,
      result: formatElicitationResult(outcome),
    });
  }

  private async handleReadFile(
    id: string | number,
    params: Record<string, unknown>,
  ): Promise<void> {
    const transport = this.transport;
    const filePath = asString(params.path);
    if (!filePath) {
      this.writeMessageTo(transport, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Missing path parameter" },
      });
      return;
    }
    try {
      let content = await readFile(filePath, "utf8");
      if (!transport || this.transport !== transport) {
        return;
      }
      const line = typeof params.line === "number" ? params.line : undefined;
      const limit = typeof params.limit === "number" ? params.limit : undefined;
      if (line !== undefined || limit !== undefined) {
        const lines = content.split("\n");
        const start = Math.max(0, (line ?? 1) - 1);
        const end = limit !== undefined ? start + limit : undefined;
        content = lines.slice(start, end).join("\n");
      }
      if (this.options.shouldMaskSensitive?.()) {
        content = maskSensitiveText(content).text;
      }
      this.writeMessageTo(transport, { jsonrpc: "2.0", id, result: { content } });
    } catch (err) {
      if (!transport || this.transport !== transport) {
        return;
      }
      this.writeMessageTo(transport, {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  private async handleWriteFile(
    id: string | number,
    params: Record<string, unknown>,
  ): Promise<void> {
    const transport = this.transport;
    const filePath = asString(params.path);
    const content = asString(params.content);
    if (!filePath || content === undefined) {
      this.writeMessageTo(transport, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Missing path or content parameter" },
      });
      return;
    }
    try {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, content, "utf8");
      if (!transport || this.transport !== transport) {
        return;
      }
      this.writeMessageTo(transport, { jsonrpc: "2.0", id, result: {} });
    } catch (err) {
      if (!transport || this.transport !== transport) {
        return;
      }
      this.writeMessageTo(transport, {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
}
