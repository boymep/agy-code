import {
  execFile as nodeExecFile,
  spawn as nodeSpawn,
  type SpawnOptions,
} from "node:child_process";
import type { Readable, Writable } from "node:stream";
import * as vscode from "vscode";
import {
  buildAgyEnv,
  DEFAULT_NO_PROXY,
  formatSpawnError,
  needsWindowsShell,
  resolveAgyBinary,
} from "./proxy";
import type { AuthLoginMode, AuthUiState } from "./types";

const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_STATUS_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_CHARS = 64 * 1024;
const MAX_ERROR_LEN = 240;

const ANSI_ESCAPE_RE = /\x1B\[[0-9;?]*[ -/]*[@-~]/g;
const URL_RE = /https:\/\/[^\s"'<>]+/gi;
const PRIORITY_AUTH_URL_RE =
  /^https:\/\/(?:accounts\.google\.com|(?:[^/]+\.)?antigravity\.google)(?:[/:?#]|$)/i;

export interface AuthChildProcess {
  stdin?: Writable | null;
  stdout?: Readable | null;
  stderr?: Readable | null;
  killed?: boolean;
  kill: (signal?: NodeJS.Signals | number) => boolean | void;
  on: {
    (
      event: "exit",
      listener: (code: number | null, signal: NodeJS.Signals | null) => void,
    ): unknown;
    (
      event: "close",
      listener: (code: number | null, signal: NodeJS.Signals | null) => void,
    ): unknown;
    (event: "error", listener: (err: Error) => void): unknown;
  };
}

export type AuthSpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => AuthChildProcess;

export interface AuthExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface AuthExecOptions {
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  windowsHide?: boolean;
  shell?: boolean;
}

export type AuthExecFileFn = (
  file: string,
  args: readonly string[],
  options: AuthExecOptions,
) => Promise<AuthExecResult>;

export interface AuthManagerOptions {
  getBinaryPath?: () => string;
  resolveBinary?: (configuredPath?: string) => string;
  buildEnv?: () => NodeJS.ProcessEnv;
  spawn?: AuthSpawnFn;
  execFile?: AuthExecFileFn;
  openExternal?: (url: string) => Promise<boolean> | boolean | Thenable<boolean>;
  onAuthenticated?: () => Promise<void> | void;
  log?: (line: string) => void;
  loginTimeoutMs?: number;
  statusTimeoutMs?: number;
  platform?: NodeJS.Platform;
}

interface ActiveLogin {
  id: number;
  mode: AuthLoginMode;
  child: AuthChildProcess;
  cancelled: boolean;
  settled: boolean;
  openedBrowser: boolean;
  url?: string;
  output: string;
  errorOutput: string;
  timer?: ReturnType<typeof setTimeout>;
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

export function extractAuthUrl(text: string): string | undefined {
  const clean = stripAnsi(text);
  const matches = clean.match(URL_RE);
  if (!matches || matches.length === 0) {
    return undefined;
  }
  const normalized = matches
    .map((raw) => raw.replace(/[.,;)\]]+$/, ""))
    .filter(Boolean);
  const prioritized = normalized.find((url) => PRIORITY_AUTH_URL_RE.test(url));
  return prioritized ?? normalized[0];
}

export function parseSignedInAccount(text: string): string | undefined {
  const clean = stripAnsi(text);
  const match = clean.match(/signed in as\s+([^\s()]+)/i);
  if (!match) {
    return undefined;
  }
  const account = match[1].replace(/[.,;]+$/, "");
  return account || undefined;
}

function extractConciseError(
  errorOutput: string,
  combinedOutput: string,
  code: number | null,
  signal: NodeJS.Signals | null,
): string {
  const pickLastLine = (raw: string): string | undefined => {
    const lines = stripAnsi(raw)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !/^https:\/\//i.test(line));
    return lines.at(-1);
  };

  const detail = pickLastLine(errorOutput) ?? pickLastLine(combinedOutput);
  if (detail) {
    return detail.length > MAX_ERROR_LEN
      ? `${detail.slice(0, MAX_ERROR_LEN - 1)}…`
      : detail;
  }
  if (signal) {
    return `Sign-in interrupted (${signal}).`;
  }
  return `Sign-in failed (exit code ${code ?? "unknown"}).`;
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: AuthExecOptions,
): Promise<AuthExecResult> {
  return new Promise((resolve, reject) => {
    nodeExecFile(
      file,
      [...args],
      {
        env: options.env,
        timeout: options.timeout,
        windowsHide: options.windowsHide ?? true,
        shell: options.shell,
        maxBuffer: 256 * 1024,
      },
      (err, stdout, stderr) => {
        const out = typeof stdout === "string" ? stdout : String(stdout ?? "");
        const errOut =
          typeof stderr === "string" ? stderr : String(stderr ?? "");
        if (!err) {
          resolve({ stdout: out, stderr: errOut, exitCode: 0 });
          return;
        }
        const code = (err as NodeJS.ErrnoException & { code?: unknown }).code;
        if (code === "ENOENT") {
          reject(err);
          return;
        }
        const exitCode = typeof code === "number" ? code : 1;
        resolve({ stdout: out, stderr: errOut || err.message, exitCode });
      },
    );
  });
}

function defaultBuildEnv(): NodeJS.ProcessEnv {
  try {
    const cfg = vscode.workspace?.getConfiguration?.("agyCode");
    if (cfg) {
      return buildAgyEnv({
        useProxy: cfg.get<boolean>("useProxy", false),
        proxyEnvPath: cfg.get<string>("proxyEnvPath", ""),
        noProxy: cfg.get<string>("noProxy", DEFAULT_NO_PROXY),
      });
    }
  } catch {
    // Fall back to process.env when vscode config is unavailable.
  }
  return { ...process.env };
}

function defaultGetBinaryPath(): string {
  try {
    return (
      vscode.workspace?.getConfiguration?.("agyCode")?.get<string>("binaryPath", "") ??
      ""
    );
  } catch {
    return "";
  }
}

function statesEqual(a: AuthUiState, b: AuthUiState): boolean {
  if (a.status !== b.status) {
    return false;
  }
  if (a.status === "idle" && b.status === "idle") {
    return a.account === b.account;
  }
  if (a.status === "required" && b.status === "required") {
    return a.message === b.message;
  }
  if (a.status === "waiting" && b.status === "waiting") {
    return a.mode === b.mode && a.url === b.url && a.message === b.message;
  }
  if (a.status === "error" && b.status === "error") {
    return a.message === b.message && a.mode === b.mode;
  }
  return false;
}

export class AuthManager implements vscode.Disposable {
  private readonly options: AuthManagerOptions;
  private readonly resolveBinaryFn: (configuredPath?: string) => string;
  private readonly spawnFn: AuthSpawnFn;
  private readonly execFileFn: AuthExecFileFn;
  private readonly openExternalFn: (
    url: string,
  ) => Promise<boolean> | boolean | Thenable<boolean>;
  private readonly loginTimeoutMs: number;
  private readonly statusTimeoutMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly listeners = new Set<(state: AuthUiState) => void>();
  private state: AuthUiState = { status: "idle" };
  private active?: ActiveLogin;
  private runCounter = 0;
  private disposed = false;

  constructor(options: AuthManagerOptions = {}) {
    this.options = options;
    this.resolveBinaryFn = options.resolveBinary ?? resolveAgyBinary;
    this.spawnFn =
      options.spawn ??
      ((command, args, spawnOptions) =>
        nodeSpawn(command, [...args], spawnOptions));
    this.execFileFn = options.execFile ?? defaultExecFile;
    this.openExternalFn =
      options.openExternal ??
      ((url: string) => vscode.env.openExternal(vscode.Uri.parse(url)));
    this.loginTimeoutMs = options.loginTimeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
    this.statusTimeoutMs = options.statusTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS;
    this.platform = options.platform ?? process.platform;
  }

  getState(): AuthUiState {
    return { ...this.state };
  }

  onDidChangeState(listener: (state: AuthUiState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  markRequired(message?: string): void {
    if (this.disposed || this.state.status === "waiting") {
      return;
    }
    this.setState(
      message ? { status: "required", message } : { status: "required" },
    );
  }

  openLoginPrompt(
    message = "Sign in or switch your Antigravity account.",
  ): void {
    if (this.disposed || this.state.status === "waiting") {
      return;
    }
    this.setState({ status: "required", message });
  }

  async checkStatus(): Promise<AuthUiState> {
    if (this.disposed) {
      return this.getState();
    }
    const binary = this.resolveBinary();
    const env = this.resolveEnv();
    const wasUnauthenticated = this.state.status !== "idle";

    try {
      const result = await this.execFileFn(binary, ["login", "--status"], {
        env,
        timeout: this.statusTimeoutMs,
        windowsHide: true,
        shell: needsWindowsShell(binary, this.platform),
      });
      if (this.disposed) {
        return this.getState();
      }
      if (result.exitCode === 0) {
        this.abortActiveProcess();
        const account = parseSignedInAccount(
          `${result.stdout}\n${result.stderr}`,
        );
        this.setState(
          account ? { status: "idle", account } : { status: "idle" },
        );
        if (wasUnauthenticated) {
          await this.notifyAuthenticated();
        }
        return this.getState();
      }
      if (this.state.status !== "waiting") {
        this.setState({
          status: "required",
          message: "Not signed in to Antigravity.",
        });
      }
      return this.getState();
    } catch (err) {
      if (this.disposed) {
        return this.getState();
      }
      const message = formatSpawnError(err, binary);
      this.setState({ status: "error", message });
      return this.getState();
    }
  }

  startLogin(mode: AuthLoginMode = "browser"): void {
    if (this.disposed) {
      return;
    }
    this.abortActiveProcess();

    const runId = ++this.runCounter;
    const binary = this.resolveBinary();
    const env = this.resolveEnv();
    const args = mode === "code" ? ["login", "--no-browser"] : ["login"];

    this.setState({
      status: "waiting",
      mode,
      message:
        mode === "browser"
          ? "Opening your browser to sign in..."
          : "Generating sign-in link...",
    });

    this.options.log?.(`Starting login (${mode}): ${binary} ${args.join(" ")}`);

    let child: AuthChildProcess;
    try {
      child = this.spawnFn(binary, args, {
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: needsWindowsShell(binary, this.platform),
      });
    } catch (err) {
      this.setState({
        status: "error",
        mode,
        message: formatSpawnError(err, binary),
      });
      return;
    }

    const active: ActiveLogin = {
      id: runId,
      mode,
      child,
      cancelled: false,
      settled: false,
      openedBrowser: false,
      output: "",
      errorOutput: "",
    };
    this.active = active;

    if (this.loginTimeoutMs > 0) {
      active.timer = setTimeout(() => {
        if (this.active !== active || active.settled) {
          return;
        }
        active.cancelled = true;
        active.settled = true;
        this.active = undefined;
        this.killChild(active.child);
        this.setState({
          status: "error",
          mode,
          message: "Sign-in timed out. Please try again.",
        });
      }, this.loginTimeoutMs);
      active.timer.unref?.();
    }

    const handleChunk = (chunk: string | Buffer, isStderr: boolean): void => {
      if (this.active !== active || active.cancelled || active.settled) {
        return;
      }
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (!text) {
        return;
      }
      active.output = appendBounded(active.output, text);
      if (isStderr) {
        active.errorOutput = appendBounded(active.errorOutput, text);
      }
      for (const line of stripAnsi(text).split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) {
          this.options.log?.(
            `[${isStderr ? "stderr" : "stdout"}] ${trimmed}`,
          );
        }
      }

      if (!active.url) {
        const url = extractAuthUrl(active.output);
        if (url) {
          active.url = url;
          this.setState({
            status: "waiting",
            mode,
            url,
            message:
              mode === "browser"
                ? "Waiting for Google sign-in in your browser..."
                : "Complete sign-in in your browser, then paste the authorization code below.",
          });
          if (mode === "code" && !active.openedBrowser) {
            active.openedBrowser = true;
            void Promise.resolve(this.openExternalFn(url)).catch((err) => {
              this.options.log?.(
                `Failed to open sign-in URL automatically: ${
                  err instanceof Error ? err.message : String(err)
                }`,
              );
            });
          }
        }
      }
    };

    child.stdout?.setEncoding?.("utf8");
    child.stdout?.on("data", (chunk: string | Buffer) => {
      handleChunk(chunk, false);
    });

    child.stderr?.setEncoding?.("utf8");
    child.stderr?.on("data", (chunk: string | Buffer) => {
      handleChunk(chunk, true);
    });

    child.on("error", (err) => {
      if (this.active !== active || active.settled) {
        return;
      }
      active.settled = true;
      this.clearActive(active);
      if (active.cancelled) {
        return;
      }
      this.setState({
        status: "error",
        mode,
        message: formatSpawnError(err, binary),
      });
    });

    const handleFinish = (
      code: number | null,
      signal: NodeJS.Signals | null,
    ): void => {
      if (this.active !== active || active.settled) {
        return;
      }
      active.settled = true;
      this.clearActive(active);
      if (active.cancelled || this.disposed) {
        return;
      }
      if (code === 0) {
        void this.completeLoginSuccess(active);
        return;
      }
      this.setState({
        status: "error",
        mode,
        message: extractConciseError(
          active.errorOutput,
          active.output,
          code,
          signal,
        ),
      });
    };

    child.on("exit", handleFinish);
    child.on("close", handleFinish);
  }

  submitCode(code: string): boolean {
    if (this.disposed) {
      return false;
    }
    const active = this.active;
    if (
      !active ||
      active.mode !== "code" ||
      active.cancelled ||
      active.settled ||
      !active.child.stdin ||
      active.child.stdin.destroyed
    ) {
      this.setState({
        status: "error",
        mode: "code",
        message: "No active code sign-in session. Start code sign-in again.",
      });
      return false;
    }
    const trimmed = code.trim();
    if (!trimmed) {
      return false;
    }
    try {
      active.child.stdin.write(`${trimmed}\n`);
      this.setState({
        status: "waiting",
        mode: "code",
        ...(active.url ? { url: active.url } : {}),
        message: "Verifying authorization code...",
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.setState({
        status: "error",
        mode: "code",
        message: `Failed to submit authorization code: ${message}`,
      });
      return false;
    }
  }

  cancelLogin(): void {
    if (this.disposed) {
      return;
    }
    this.abortActiveProcess();
    this.setState({ status: "required" });
  }

  dispose(): void {
    this.disposed = true;
    this.abortActiveProcess();
    this.listeners.clear();
  }

  private async completeLoginSuccess(active: ActiveLogin): Promise<void> {
    let account = parseSignedInAccount(active.output);
    if (!account) {
      account = await this.probeSignedInAccount();
    }
    if (this.disposed || this.active) {
      return;
    }
    this.setState(account ? { status: "idle", account } : { status: "idle" });
    await this.notifyAuthenticated();
  }

  private async probeSignedInAccount(): Promise<string | undefined> {
    const binary = this.resolveBinary();
    const env = this.resolveEnv();
    try {
      const res = await this.execFileFn(binary, ["login", "--status"], {
        env,
        timeout: this.statusTimeoutMs,
        windowsHide: true,
        shell: needsWindowsShell(binary, this.platform),
      });
      if (res.exitCode === 0) {
        return parseSignedInAccount(`${res.stdout}\n${res.stderr}`);
      }
    } catch {
      // Login already succeeded; account probe is best-effort.
    }
    return undefined;
  }

  private async notifyAuthenticated(): Promise<void> {
    if (!this.options.onAuthenticated) {
      return;
    }
    try {
      await this.options.onAuthenticated();
    } catch (err) {
      this.options.log?.(
        `Post-login recovery failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private resolveBinary(): string {
    const configured = this.options.getBinaryPath
      ? this.options.getBinaryPath()
      : defaultGetBinaryPath();
    return this.resolveBinaryFn(configured);
  }

  private resolveEnv(): NodeJS.ProcessEnv {
    return this.options.buildEnv ? this.options.buildEnv() : defaultBuildEnv();
  }

  private clearActive(active: ActiveLogin): void {
    if (active.timer) {
      clearTimeout(active.timer);
      active.timer = undefined;
    }
    if (this.active === active) {
      this.active = undefined;
    }
  }

  private abortActiveProcess(): void {
    const active = this.active;
    if (!active) {
      return;
    }
    active.cancelled = true;
    active.settled = true;
    this.clearActive(active);
    this.killChild(active.child);
  }

  private killChild(child: AuthChildProcess): void {
    try {
      if (!child.killed) {
        child.kill();
      }
    } catch {
      // Ignore kill errors on already-exited processes.
    }
  }

  private setState(next: AuthUiState): void {
    if (statesEqual(this.state, next)) {
      return;
    }
    this.state = { ...next };
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

function appendBounded(existing: string, chunk: string): string {
  const next = existing + chunk;
  if (next.length <= MAX_OUTPUT_CHARS) {
    return next;
  }
  return next.slice(-MAX_OUTPUT_CHARS);
}
