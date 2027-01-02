import { spawn, type ChildProcess } from "node:child_process";
import * as vscode from "vscode";
import {
  buildAgyEnv,
  DEFAULT_NO_PROXY,
  formatSpawnError,
  needsWindowsShell,
  resolveAgyBinary,
} from "./proxy";
import type { QuotaBucket, QuotaGroup } from "./types";

const QUOTA_TIMEOUT_MS = 30_000;
const QUOTA_KILL_GRACE_MS = 2_000;
const QUOTA_MAX_BUFFER = 1024 * 1024;
const QUOTA_ARGS = ["-p", "/usage", "--output-format", "json"];

interface RawQuotaBucket {
  id?: unknown;
  window?: unknown;
  remaining_fraction?: unknown;
  reset_time?: unknown;
  description?: unknown;
}

interface RawQuotaGroup {
  name?: unknown;
  buckets?: unknown;
}

interface RawUsagePayload {
  status?: unknown;
  error?: unknown;
  response?: unknown;
  command?: {
    data?: {
      groups?: unknown;
    };
  };
}

function parseJsonPayload(raw: string): RawUsagePayload | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start < 0 || end <= start) {
      return undefined;
    }
    try {
      parsed = JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }

  if (!parsed || typeof parsed !== "object") {
    return undefined;
  }
  return parsed as RawUsagePayload;
}

function parseResetTime(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) {
    return undefined;
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    return undefined;
  }
  if (new Date(ms).getUTCFullYear() <= 1971) {
    return undefined;
  }
  return raw;
}

function toPercent(fraction: number): number {
  return Math.round(Math.max(0, Math.min(1, fraction)) * 100);
}

function windowRank(window: string): number {
  if (window === "5h") {
    return 0;
  }
  if (window === "weekly") {
    return 1;
  }
  return 2;
}

export function parseQuotaOutput(raw: string): QuotaGroup[] {
  const payload = parseJsonPayload(raw);
  const rawGroups = payload?.command?.data?.groups;
  if (!Array.isArray(rawGroups)) {
    return [];
  }

  const groups: QuotaGroup[] = [];
  for (const rawGroup of rawGroups) {
    if (!rawGroup || typeof rawGroup !== "object") {
      continue;
    }
    const { name, buckets: rawBuckets } = rawGroup as RawQuotaGroup;
    if (typeof name !== "string" || !name || !Array.isArray(rawBuckets)) {
      continue;
    }

    const buckets: QuotaBucket[] = [];
    for (const rawBucket of rawBuckets) {
      if (!rawBucket || typeof rawBucket !== "object") {
        continue;
      }
      const { id, window, remaining_fraction, reset_time, description } =
        rawBucket as RawQuotaBucket;
      if (
        typeof id !== "string" ||
        !id ||
        typeof window !== "string" ||
        !window ||
        typeof remaining_fraction !== "number" ||
        !Number.isFinite(remaining_fraction)
      ) {
        continue;
      }

      const bucket: QuotaBucket = {
        id,
        window,
        remainingPercent: toPercent(remaining_fraction),
      };
      const resetTime = parseResetTime(reset_time);
      if (resetTime) {
        bucket.resetTime = resetTime;
      }
      if (typeof description === "string" && description) {
        bucket.description = description;
      }
      buckets.push(bucket);
    }

    buckets.sort((a, b) => windowRank(a.window) - windowRank(b.window));
    if (buckets.length > 0) {
      groups.push({ name, buckets });
    }
  }

  return groups;
}

function createAbortError(): Error {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

function extractPayloadError(
  payload: RawUsagePayload | undefined,
): string | undefined {
  if (!payload) {
    return undefined;
  }
  const errorText =
    typeof payload.error === "string" ? payload.error.trim() : "";
  if (errorText) {
    return errorText;
  }
  const responseText =
    typeof payload.response === "string" ? payload.response.trim() : "";
  if (responseText) {
    return responseText;
  }
  return undefined;
}

function extractNonZeroExitError(
  stdout: string,
  stderr: string,
  code: number | null,
  exitSignal: NodeJS.Signals | null,
  binaryPath: string,
): string {
  const jsonError = extractPayloadError(parseJsonPayload(stdout));
  if (jsonError) {
    return jsonError;
  }
  const trimmedStderr = stderr.trim();
  if (trimmedStderr) {
    return trimmedStderr;
  }
  const trimmedStdout = stdout.trim();
  if (trimmedStdout) {
    return trimmedStdout;
  }
  const exitErr = new Error(
    exitSignal
      ? `agy CLI terminated by signal ${exitSignal}`
      : `agy CLI exited with code ${code}`,
  );
  return formatSpawnError(exitErr, binaryPath);
}

function parseQuotaResponse(stdout: string): QuotaGroup[] {
  const payload = parseJsonPayload(stdout);
  const explicitError =
    typeof payload?.error === "string" ? payload.error.trim() : "";
  if (payload?.status === "ERROR" || explicitError) {
    const responseText =
      typeof payload?.response === "string" ? payload.response.trim() : "";
    throw new Error(
      explicitError || responseText || "Failed to load usage limits",
    );
  }
  if (!payload || !Array.isArray(payload.command?.data?.groups)) {
    const trimmed = stdout.trim();
    const snippet =
      trimmed.length > 200 ? `${trimmed.slice(0, 200)}...` : trimmed;
    throw new Error(
      snippet
        ? `Unexpected usage response from agy CLI: ${snippet}`
        : "Unexpected usage response from agy CLI",
    );
  }

  const groups = parseQuotaOutput(stdout);
  if (groups.length === 0) {
    throw new Error("No usage limits returned by agy CLI");
  }
  return groups;
}

function quoteWindowsCmdArg(arg: string): string {
  if (!/[\s"&|<>^()%!]/.test(arg) && !arg.startsWith("/")) {
    return arg;
  }
  return `"${arg.replace(/"/g, '""')}"`;
}

function buildWindowsCmdCommand(
  binaryPath: string,
  args: readonly string[],
): string {
  const quotedBinary = `"${binaryPath.replace(/"/g, '""')}"`;
  const quotedArgs = args.map((arg) => quoteWindowsCmdArg(arg)).join(" ");
  return `"${quotedBinary}${quotedArgs ? ` ${quotedArgs}` : ""}"`;
}

export async function fetchQuota(
  output?: vscode.OutputChannel,
  signal?: AbortSignal,
): Promise<QuotaGroup[]> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const cfg = vscode.workspace.getConfiguration("agyCode");
  const binaryPath = resolveAgyBinary(cfg.get<string>("binaryPath", ""));
  const proxyEnvPath = cfg.get<string>("proxyEnvPath", "");
  const useProxy = cfg.get<boolean>("useProxy", false);
  const noProxy = cfg.get<string>("noProxy", DEFAULT_NO_PROXY);

  const env = buildAgyEnv({
    useProxy,
    proxyEnvPath,
    noProxy,
    warn: (message) => output?.appendLine(`[warn] ${message}`),
  });

  return new Promise<QuotaGroup[]>((resolve, reject) => {
    let child: ChildProcess;
    try {
      if (needsWindowsShell(binaryPath)) {
        const quotedCommand = buildWindowsCmdCommand(binaryPath, QUOTA_ARGS);
        child = spawn(
          process.env.ComSpec || "cmd.exe",
          ["/d", "/s", "/c", quotedCommand],
          {
            env,
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
            windowsVerbatimArguments: true,
          },
        );
      } else {
        child = spawn(binaryPath, QUOTA_ARGS, {
          env,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
      }
    } catch (err) {
      reject(new Error(formatSpawnError(err, binaryPath)));
      return;
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let exited = false;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;

    const clearKillTimer = (): void => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    const cleanupListeners = (): void => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const terminateChild = (): void => {
      if (exited || killTimer) {
        return;
      }
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore if the process has already exited.
      }
      killTimer = setTimeout(() => {
        killTimer = undefined;
        if (!exited) {
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore if the process has already exited.
          }
        }
      }, QUOTA_KILL_GRACE_MS);
      killTimer.unref?.();
    };

    const finishResolve = (groups: QuotaGroup[]): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupListeners();
      resolve(groups);
    };

    const finishReject = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupListeners();
      reject(err);
    };

    const onAbort = (): void => {
      terminateChild();
      finishReject(createAbortError());
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    timeoutTimer = setTimeout(() => {
      terminateChild();
      finishReject(
        new Error(
          `Timed out loading usage limits after ${Math.round(QUOTA_TIMEOUT_MS / 1000)}s`,
        ),
      );
    }, QUOTA_TIMEOUT_MS);
    timeoutTimer.unref?.();

    const appendChunk = (
      chunk: Buffer | string,
      target: Buffer[],
      isStdout: boolean,
    ): void => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      if (isStdout) {
        stdoutBytes += buf.length;
        if (stdoutBytes > QUOTA_MAX_BUFFER) {
          terminateChild();
          finishReject(new Error("Usage output exceeded maximum buffer size"));
          return;
        }
      } else {
        stderrBytes += buf.length;
        if (stderrBytes > QUOTA_MAX_BUFFER) {
          terminateChild();
          finishReject(new Error("Usage output exceeded maximum buffer size"));
          return;
        }
      }
      target.push(buf);
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      appendChunk(chunk, stdoutChunks, true);
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      appendChunk(chunk, stderrChunks, false);
    });

    child.once("error", (err) => {
      exited = true;
      clearKillTimer();
      finishReject(new Error(formatSpawnError(err, binaryPath)));
    });

    child.once("close", (code, exitSignal) => {
      exited = true;
      clearKillTimer();
      if (settled) {
        cleanupListeners();
        return;
      }
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code !== 0) {
        finishReject(
          new Error(
            extractNonZeroExitError(
              stdout,
              stderr,
              code,
              exitSignal,
              binaryPath,
            ),
          ),
        );
        return;
      }
      try {
        finishResolve(parseQuotaResponse(stdout));
      } catch (err) {
        finishReject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}
