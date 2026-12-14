import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";

export const DEFAULT_NO_PROXY = "localhost,127.0.0.1,::1";

export interface ProxyOptions {
  useProxy: boolean;
  proxyEnvPath: string;
  noProxy: string;
  baseEnv?: NodeJS.ProcessEnv;
  warn?: (message: string) => void;
}

export interface ResolveBinaryOptions {
  pathEnv?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (filePath: string) => boolean;
  readDir?: (dirPath: string) => string[];
}

export function expandHome(filePath: string, homeDir: string = homedir()): string {
  if (filePath === "~") {
    return homeDir;
  }
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return join(homeDir, filePath.slice(2));
  }
  return filePath;
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(filePath).isFile()) {
      return false;
    }
    if (platform !== "win32") {
      accessSync(filePath, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function needsWindowsShell(
  binary: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "win32" && /\.(?:cmd|bat)$/i.test(binary);
}

export function normalizeAcpCwd(
  rawPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  let value = rawPath.trim();
  if (!value) {
    return "";
  }
  if (platform === "win32") {
    value = value.replace(/^\/?([a-zA-Z])%3[aA](?=\/|\\|$)/, "$1:");
    value = value.replace(/^\/([a-zA-Z]:)(?=\/|\\|$)/, "$1");
    if (/^[a-zA-Z]:$/.test(value)) {
      value = `${value}\\`;
    }
    if (/^[a-zA-Z]:[\\/]/.test(value)) {
      return win32.resolve(value);
    }
  }
  return value;
}

export function formatSpawnError(err: unknown, binary: string): string {
  const code =
    err && typeof err === "object" && "code" in err
      ? (err as { code?: unknown }).code
      : undefined;
  const message = err instanceof Error ? err.message : String(err);
  if (code === "ENOENT" || message.includes("ENOENT")) {
    return `Antigravity CLI (agy) not found (${binary}). Install agy or set agyCode.binaryPath in Settings.`;
  }
  return message;
}

function listEntries(
  dirPath: string,
  readDir: (dirPath: string) => string[],
): string[] {
  try {
    return readDir(dirPath);
  } catch {
    return [];
  }
}

function fallbackCandidates(
  home: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  readDir: (dirPath: string) => string[],
): string[] {
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
    const appData = env.APPDATA || win32.join(home, "AppData", "Roaming");
    const dirs = [
      win32.join(localAppData, "agy", "bin"),
      win32.join(localAppData, "Microsoft", "WinGet", "Links"),
      win32.join(localAppData, "Programs", "Antigravity", "bin"),
      win32.join(localAppData, "Programs", "antigravity", "bin"),
      win32.join(home, ".local", "bin"),
      win32.join(home, ".antigravity", "bin"),
    ];
    const candidates: string[] = [];
    for (const dir of dirs) {
      candidates.push(win32.join(dir, "agy.exe"), win32.join(dir, "agy.cmd"));
    }
    const packagesDir = win32.join(localAppData, "Microsoft", "WinGet", "Packages");
    for (const entry of listEntries(packagesDir, readDir)) {
      if (/^Google\.AntigravityCLI/i.test(entry)) {
        candidates.push(
          win32.join(packagesDir, entry, "agy.exe"),
          win32.join(packagesDir, entry, "agy.cmd"),
        );
      }
    }
    candidates.push(win32.join(appData, "npm", "agy.cmd"));
    return candidates;
  }

  return [
    posix.join(home, ".local", "bin", "agy"),
    posix.join(home, ".antigravity", "bin", "agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ];
}

export function resolveAgyBinary(
  configuredPath?: string,
  opts?: ResolveBinaryOptions,
): string {
  const platform = opts?.platform ?? process.platform;
  const env = opts?.env ?? process.env;
  const home = opts?.homeDir ?? homedir();
  const trimmed = configuredPath?.trim();
  if (trimmed) {
    return expandHome(trimmed, home);
  }

  const pathApi = platform === "win32" ? win32 : posix;
  const pathNames =
    platform === "win32" ? ["agy.exe", "agy.cmd", "agy.bat"] : ["agy"];
  const check =
    opts?.exists ?? ((filePath: string) => isExecutableFile(filePath, platform));
  const readDir = opts?.readDir ?? ((dirPath: string) => readdirSync(dirPath));
  const searchPath = opts?.pathEnv ?? env.PATH ?? env.Path ?? "";

  for (const rawDir of searchPath.split(pathApi.delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) {
      continue;
    }
    for (const name of pathNames) {
      const candidate = pathApi.join(dir, name);
      if (check(candidate)) {
        return candidate;
      }
    }
  }

  for (const candidate of fallbackCandidates(home, platform, env, readDir)) {
    if (check(candidate)) {
      return candidate;
    }
  }

  return "agy";
}

export function parseProxyEnv(content: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const stripped = line.replace(/^export\s+/, "");
    const eqIndex = stripped.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = stripped.slice(0, eqIndex).trim();
    if (!key) {
      continue;
    }
    let val = stripped.slice(eqIndex + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

export function buildAgyEnv(options: ProxyOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(options.baseEnv ?? process.env) };
  if (!options.useProxy || !options.proxyEnvPath?.trim()) {
    return env;
  }

  const resolvedPath = expandHome(options.proxyEnvPath);
  let parsed: Record<string, string> = {};

  if (existsSync(resolvedPath)) {
    const content = readFileSync(resolvedPath, "utf8");
    parsed = parseProxyEnv(content);
  } else {
    options.warn?.(`Proxy env file not found: ${resolvedPath}`);
  }

  for (const [key, val] of Object.entries(parsed)) {
    if (key === "SSL_CERT_FILE") {
      continue;
    }
    env[key] = val;
  }

  const httpProxy = parsed.HTTP_PROXY;
  if (httpProxy) {
    if (!("HTTPS_PROXY" in parsed)) {
      env.HTTPS_PROXY = httpProxy;
    }
    if (!("http_proxy" in parsed)) {
      env.http_proxy = httpProxy;
    }
    if (!("https_proxy" in parsed)) {
      env.https_proxy = httpProxy;
    }
  }

  const noProxy = options.noProxy.trim();
  if (noProxy) {
    env.NO_PROXY = noProxy;
    env.no_proxy = noProxy;
  }

  return env;
}
