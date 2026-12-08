import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as vscode from "vscode";
import {
  buildAgyEnv,
  DEFAULT_NO_PROXY,
  formatSpawnError,
  needsWindowsShell,
  resolveAgyBinary,
} from "./proxy";
import type { QuotaBucket, QuotaGroup } from "./types";

const execFileAsync = promisify(execFile);

const QUOTA_TIMEOUT_MS = 15_000;
const QUOTA_MAX_BUFFER = 1024 * 1024;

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

export async function fetchQuota(
  output?: vscode.OutputChannel,
): Promise<QuotaGroup[]> {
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

  try {
    const { stdout } = await execFileAsync(binaryPath, ["usage", "--json"], {
      env,
      timeout: QUOTA_TIMEOUT_MS,
      maxBuffer: QUOTA_MAX_BUFFER,
      windowsHide: true,
      shell: needsWindowsShell(binaryPath),
    });

    return parseQuotaOutput(stdout);
  } catch (err) {
    throw new Error(formatSpawnError(err, binaryPath));
  }
}
