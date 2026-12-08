import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export const DEFAULT_NO_PROXY = "localhost,127.0.0.1,::1";

export interface ProxyOptions {
  useProxy: boolean;
  proxyEnvPath: string;
  noProxy: string;
  baseEnv?: NodeJS.ProcessEnv;
  warn?: (message: string) => void;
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

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) {
      return false;
    }
    if (process.platform !== "win32") {
      accessSync(filePath, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveAgyBinary(
  configuredPath?: string,
  pathEnv?: string,
  homeDir?: string,
): string {
  const resolvedHome = homeDir ?? homedir();
  const trimmed = configuredPath?.trim();
  if (trimmed) {
    return expandHome(trimmed, resolvedHome);
  }

  const binName = process.platform === "win32" ? "agy.exe" : "agy";
  const searchPath = pathEnv ?? process.env.PATH ?? "";
  for (const rawDir of searchPath.split(delimiter)) {
    const dir = rawDir.trim();
    if (!dir) {
      continue;
    }
    const candidate = join(dir, binName);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  const localBin = join(resolvedHome, ".local", "bin", binName);
  if (existsSync(localBin)) {
    return localBin;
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
