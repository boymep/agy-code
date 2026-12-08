import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildAgyEnv,
  expandHome,
  formatSpawnError,
  needsWindowsShell,
  parseProxyEnv,
  resolveAgyBinary,
} from "../proxy";

const tempDirs: string[] = [];

function createTempFile(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "agy-proxy-test-"));
  tempDirs.push(dir);
  const filePath = join(dir, name);
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("expandHome", () => {
  it("expands leading tilde to home directory", () => {
    expect(expandHome("~")).toBe(homedir());
    expect(expandHome("~/.config/agy/proxy.env")).toBe(
      join(homedir(), ".config/agy/proxy.env"),
    );
    expect(expandHome("/etc/proxy.env")).toBe("/etc/proxy.env");
  });
});

describe("parseProxyEnv", () => {
  it("parses export statements, quotes, comments, and whitespace", () => {
    const raw = [
      "",
      "  # comment line",
      'export HTTP_PROXY="http://user:p=ss@127.0.0.1:3128"',
      "  HTTPS_PROXY = 'http://127.0.0.1:8080'  ",
      "CUSTOM_VAR=plain_value",
      "INVALID_LINE_WITHOUT_EQ",
      "=missing_key",
    ].join("\n");

    expect(parseProxyEnv(raw)).toEqual({
      HTTP_PROXY: "http://user:p=ss@127.0.0.1:3128",
      HTTPS_PROXY: "http://127.0.0.1:8080",
      CUSTOM_VAR: "plain_value",
    });
  });
});

describe("buildAgyEnv", () => {
  it("mirrors HTTP_PROXY and sets NO_PROXY without touching SSL_CERT_FILE", () => {
    const proxyPath = createTempFile(
      "proxy.env",
      [
        'export HTTP_PROXY="http://127.0.0.1:3128"',
        'SSL_CERT_FILE="/bad/cert.pem"',
      ].join("\n"),
    );

    const env = buildAgyEnv({
      useProxy: true,
      proxyEnvPath: proxyPath,
      noProxy: "localhost,127.0.0.1,.example.com",
      baseEnv: { PATH: "/usr/bin", SSL_CERT_FILE: "/keep/original.pem" },
    });

    expect(env.HTTP_PROXY).toBe("http://127.0.0.1:3128");
    expect(env.HTTPS_PROXY).toBe("http://127.0.0.1:3128");
    expect(env.http_proxy).toBe("http://127.0.0.1:3128");
    expect(env.https_proxy).toBe("http://127.0.0.1:3128");
    expect(env.NO_PROXY).toBe("localhost,127.0.0.1,.example.com");
    expect(env.no_proxy).toBe("localhost,127.0.0.1,.example.com");
    expect(env.SSL_CERT_FILE).toBe("/keep/original.pem");
  });

  it("does not set SSL_CERT_FILE when absent in baseEnv", () => {
    const proxyPath = createTempFile(
      "proxy.env",
      'HTTP_PROXY="http://127.0.0.1:3128"\nSSL_CERT_FILE="/should/ignore.pem"\n',
    );

    const env = buildAgyEnv({
      useProxy: true,
      proxyEnvPath: proxyPath,
      noProxy: "",
      baseEnv: { PATH: "/usr/bin" },
    });

    expect(env.SSL_CERT_FILE).toBeUndefined();
  });

  it("keeps explicit HTTPS_PROXY and lowercase overrides from proxy.env", () => {
    const proxyPath = createTempFile(
      "proxy.env",
      [
        "HTTP_PROXY=http://127.0.0.1:3128",
        "HTTPS_PROXY=http://127.0.0.1:3129",
        "http_proxy=http://127.0.0.1:3130",
      ].join("\n"),
    );

    const env = buildAgyEnv({
      useProxy: true,
      proxyEnvPath: proxyPath,
      noProxy: "",
      baseEnv: {},
    });

    expect(env.HTTP_PROXY).toBe("http://127.0.0.1:3128");
    expect(env.HTTPS_PROXY).toBe("http://127.0.0.1:3129");
    expect(env.http_proxy).toBe("http://127.0.0.1:3130");
    expect(env.https_proxy).toBe("http://127.0.0.1:3128");
  });

  it("returns baseEnv untouched when useProxy is false", () => {
    const proxyPath = createTempFile(
      "proxy.env",
      "HTTP_PROXY=http://127.0.0.1:3128\n",
    );

    const env = buildAgyEnv({
      useProxy: false,
      proxyEnvPath: proxyPath,
      noProxy: "localhost",
      baseEnv: { PATH: "/usr/bin" },
    });

    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("warns and continues gracefully when proxy.env does not exist", () => {
    const warn = vi.fn();
    const env = buildAgyEnv({
      useProxy: true,
      proxyEnvPath: "/nonexistent/path/agy-proxy.env",
      noProxy: "localhost",
      baseEnv: { PATH: "/usr/bin" },
      warn,
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(env.HTTP_PROXY).toBeUndefined();
    expect(env.NO_PROXY).toBe("localhost");
    expect(env.no_proxy).toBe("localhost");
  });

  it("returns baseEnv untouched when proxyEnvPath is empty", () => {
    const warn = vi.fn();
    const env = buildAgyEnv({
      useProxy: true,
      proxyEnvPath: "   ",
      noProxy: "localhost",
      baseEnv: { PATH: "/usr/bin" },
      warn,
    });

    expect(warn).not.toHaveBeenCalled();
    expect(env).toEqual({ PATH: "/usr/bin" });
  });
});

describe("resolveAgyBinary", () => {
  const binName = process.platform === "win32" ? "agy.exe" : "agy";

  it("returns expanded configured path when provided", () => {
    expect(
      resolveAgyBinary("~/custom/agy", { pathEnv: "", homeDir: "/Users/alice" }),
    ).toBe(join("/Users/alice", "custom/agy"));
    expect(
      resolveAgyBinary("  /opt/bin/agy  ", {
        pathEnv: "",
        homeDir: "/Users/alice",
      }),
    ).toBe("/opt/bin/agy");
  });

  it("detects executable agy on PATH before ~/.local/bin/agy", () => {
    const root = mkdtempSync(join(tmpdir(), "agy-resolve-"));
    tempDirs.push(root);
    const binDir = join(root, "bin");
    const homeDir = join(root, "home");
    const localBinDir = join(homeDir, ".local", "bin");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(localBinDir, { recursive: true });

    const pathBin = join(binDir, binName);
    const localBin = join(localBinDir, binName);
    writeFileSync(pathBin, "#!/bin/sh\n", "utf8");
    writeFileSync(localBin, "#!/bin/sh\n", "utf8");
    if (process.platform !== "win32") {
      chmodSync(pathBin, 0o755);
      chmodSync(localBin, 0o755);
    }

    expect(
      resolveAgyBinary("", {
        pathEnv: `${join(root, "empty")}${delimiter}${binDir}`,
        homeDir,
      }),
    ).toBe(pathBin);
  });

  it("falls back to ~/.local/bin/agy when not found on PATH", () => {
    const root = mkdtempSync(join(tmpdir(), "agy-resolve-"));
    tempDirs.push(root);
    const homeDir = join(root, "home");
    const localBinDir = join(homeDir, ".local", "bin");
    mkdirSync(localBinDir, { recursive: true });
    const localBin = join(localBinDir, binName);
    writeFileSync(localBin, "#!/bin/sh\n", "utf8");
    if (process.platform !== "win32") {
      chmodSync(localBin, 0o755);
    }

    expect(
      resolveAgyBinary("", { pathEnv: join(root, "missing"), homeDir }),
    ).toBe(localBin);
  });

  it("falls back to bare agy when absent from PATH and standard locations", () => {
    expect(
      resolveAgyBinary("", {
        pathEnv: "/missing",
        homeDir: "/Users/alice",
        platform: "darwin",
        exists: () => false,
      }),
    ).toBe("agy");
  });

  it("finds %LOCALAPPDATA%\\agy\\bin\\agy.exe on Windows when PATH is missing agy", () => {
    const expected = "C:\\Users\\alice\\AppData\\Local\\agy\\bin\\agy.exe";
    const resolved = resolveAgyBinary("", {
      pathEnv: "",
      homeDir: "C:\\Users\\alice",
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
      exists: (candidate) => candidate === expected,
    });
    expect(resolved).toBe(expected);
  });

  it("finds agy.cmd in %APPDATA%\\npm on Windows", () => {
    const expected = "C:\\Users\\alice\\AppData\\Roaming\\npm\\agy.cmd";
    const resolved = resolveAgyBinary("", {
      pathEnv: "C:\\Windows\\System32",
      homeDir: "C:\\Users\\alice",
      platform: "win32",
      env: {
        LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
        APPDATA: "C:\\Users\\alice\\AppData\\Roaming",
      },
      exists: (candidate) => candidate === expected,
      readDir: () => [],
    });
    expect(resolved).toBe(expected);
  });

  it("finds agy.exe in %LOCALAPPDATA%\\Microsoft\\WinGet\\Links on Windows", () => {
    const expected =
      "C:\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Links\\agy.exe";
    const resolved = resolveAgyBinary("", {
      pathEnv: "",
      homeDir: "C:\\Users\\alice",
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
      exists: (candidate) => candidate === expected,
      readDir: () => [],
    });
    expect(resolved).toBe(expected);
  });

  it("finds Google.AntigravityCLI agy.exe in WinGet Packages on Windows", () => {
    const packagesDir =
      "C:\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages";
    const expected = `${packagesDir}\\Google.AntigravityCLI_Microsoft.Winget.Source_8wekyb3d8bbwe\\agy.exe`;
    const resolved = resolveAgyBinary("", {
      pathEnv: "",
      homeDir: "C:\\Users\\alice",
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
      readDir: (dir) =>
        dir === packagesDir
          ? [
              "Other.Tool_123",
              "Google.AntigravityCLI_Microsoft.Winget.Source_8wekyb3d8bbwe",
            ]
          : [],
      exists: (candidate) => candidate === expected,
    });
    expect(resolved).toBe(expected);
  });

  it("ignores missing or unreadable WinGet Packages directory", () => {
    const resolved = resolveAgyBinary("", {
      pathEnv: "",
      homeDir: "C:\\Users\\alice",
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
      readDir: () => {
        throw new Error("ENOENT");
      },
      exists: () => false,
    });
    expect(resolved).toBe("agy");
  });

  it("checks ~/.local/bin/agy and /opt/homebrew/bin/agy on macOS/Linux", () => {
    expect(
      resolveAgyBinary("", {
        pathEnv: "",
        homeDir: "/Users/alice",
        platform: "darwin",
        exists: (candidate) => candidate === "/Users/alice/.local/bin/agy",
      }),
    ).toBe("/Users/alice/.local/bin/agy");

    expect(
      resolveAgyBinary("", {
        pathEnv: "",
        homeDir: "/Users/alice",
        platform: "darwin",
        exists: (candidate) => candidate === "/opt/homebrew/bin/agy",
      }),
    ).toBe("/opt/homebrew/bin/agy");
  });
});

describe("needsWindowsShell", () => {
  it("returns true for .cmd and .bat only on win32", () => {
    expect(needsWindowsShell("C:\\Users\\alice\\AppData\\Roaming\\npm\\agy.cmd", "win32")).toBe(true);
    expect(needsWindowsShell("C:\\tools\\agy.BAT", "win32")).toBe(true);
    expect(needsWindowsShell("C:\\Users\\alice\\AppData\\Local\\agy\\bin\\agy.exe", "win32")).toBe(false);
    expect(needsWindowsShell("/usr/local/bin/agy.cmd", "darwin")).toBe(false);
  });
});

describe("formatSpawnError", () => {
  it("returns actionable message on ENOENT", () => {
    const err = Object.assign(new Error("spawn agy ENOENT"), { code: "ENOENT" });
    expect(formatSpawnError(err, "agy")).toBe(
      "Antigravity CLI (agy) not found (agy). Install agy or set agyCode.binaryPath in Settings.",
    );
    expect(formatSpawnError(new Error("spawn /bad/agy ENOENT"), "/bad/agy")).toBe(
      "Antigravity CLI (agy) not found (/bad/agy). Install agy or set agyCode.binaryPath in Settings.",
    );
  });

  it("preserves non-ENOENT error messages", () => {
    expect(formatSpawnError(new Error("EACCES permission denied"), "agy")).toBe(
      "EACCES permission denied",
    );
    expect(formatSpawnError("plain failure", "agy")).toBe("plain failure");
  });
});
