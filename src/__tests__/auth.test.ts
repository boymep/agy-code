import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AcpClient,
  AcpRpcError,
  isAuthRequiredError,
  parseJsonRpcLine,
  type AcpTransport,
  type JsonRpcMessage,
} from "../acp";
import {
  AuthManager,
  extractAuthUrl,
  parseSignedInAccount,
  type AuthChildProcess,
  type AuthExecFileFn,
  type AuthSpawnFn,
} from "../auth";
import type { AuthUiState } from "../types";

vi.mock("vscode", () => ({
  Uri: {
    parse: (url: string) => ({ toString: () => url }),
  },
  env: {
    openExternal: vi.fn(async () => true),
  },
  workspace: {
    getConfiguration: () => ({
      get: (_key: string, fallback?: unknown) => fallback,
    }),
  },
}));

class FakeChildProcess extends EventEmitter implements AuthChildProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  stdinWritten = "";
  killCalls = 0;

  constructor() {
    super();
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk: string) => {
      this.stdinWritten += chunk;
    });
  }

  kill(): boolean {
    this.killed = true;
    this.killCalls += 1;
    return true;
  }
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

function createMockAcpTransport(): {
  transport: AcpTransport;
  sendToClient: (msg: JsonRpcMessage) => void;
  onClientMessage: (handler: (msg: JsonRpcMessage) => void) => void;
} {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const handlers: Array<(msg: JsonRpcMessage) => void> = [];
  let buffer = "";

  clientToServer.setEncoding("utf8");
  clientToServer.on("data", (chunk: string) => {
    buffer += chunk;
    let idx = buffer.indexOf("\n");
    while (idx !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      const msg = parseJsonRpcLine(line);
      if (msg) {
        for (const handler of handlers) {
          handler(msg);
        }
      }
      idx = buffer.indexOf("\n");
    }
  });

  return {
    transport: {
      input: serverToClient,
      output: clientToServer,
      close: () => {
        clientToServer.end();
        serverToClient.end();
      },
    },
    sendToClient: (msg) => serverToClient.write(`${JSON.stringify(msg)}\n`),
    onClientMessage: (handler) => handlers.push(handler),
  };
}

describe("isAuthRequiredError & AcpRpcError", () => {
  it("detects AcpRpcError with code -32000 and preserves exact error message format", () => {
    const err = new AcpRpcError(-32000, "Authentication required");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(AcpRpcError);
    expect(err.code).toBe(-32000);
    expect(err.message).toBe("Authentication required (code -32000)");
    expect(isAuthRequiredError(err)).toBe(true);
  });

  it("detects auth-required messages and ignores unrelated errors", () => {
    expect(isAuthRequiredError(new AcpRpcError(-32603, "Internal error"))).toBe(
      false,
    );
    expect(
      isAuthRequiredError(new Error("Authentication required (code -32000)")),
    ).toBe(true);
    expect(isAuthRequiredError(new Error("User is not signed in"))).toBe(true);
    expect(isAuthRequiredError(new Error("Request unauthenticated"))).toBe(true);
    expect(isAuthRequiredError(new Error("Please run agy login first"))).toBe(
      true,
    );
    expect(isAuthRequiredError(new Error("Connection reset by peer"))).toBe(
      false,
    );
    expect(isAuthRequiredError(null)).toBe(false);
    expect(isAuthRequiredError(undefined)).toBe(false);
  });

  it("throws AcpRpcError and stores authMethods on AcpClient", async () => {
    const mock = createMockAcpTransport();
    mock.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        mock.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: 1,
            authMethods: [
              {
                id: "oauth-personal",
                name: "Continue with Google",
                description: "Log in with your Google account",
              },
            ],
          },
        });
      } else if (msg.method === "session/new") {
        mock.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32000,
            message: "Authentication required",
          },
        });
      }
    });

    const acp = new AcpClient({ createTransport: () => mock.transport });
    await acp.ensureStarted();
    expect(acp.getAuthMethods()).toEqual([
      {
        id: "oauth-personal",
        name: "Continue with Google",
        description: "Log in with your Google account",
      },
    ]);

    let caught: unknown;
    try {
      await acp.newSession("/repo");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AcpRpcError);
    expect((caught as AcpRpcError).code).toBe(-32000);
    expect((caught as AcpRpcError).message).toBe(
      "Authentication required (code -32000)",
    );
    expect(isAuthRequiredError(caught)).toBe(true);
    acp.dispose();
  });
});

describe("extractAuthUrl", () => {
  it("extracts Google OAuth URL from agy login output", () => {
    const output = [
      "Opening your browser to sign in with Google...",
      "If the browser doesn't open automatically, visit:",
      "  https://accounts.google.com/o/oauth2/auth?client_id=123&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fauth%2Fcallback&state=abc=",
      "Waiting for sign-in to complete...",
    ].join("\n");
    expect(extractAuthUrl(output)).toBe(
      "https://accounts.google.com/o/oauth2/auth?client_id=123&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fauth%2Fcallback&state=abc=",
    );
  });

  it("prioritizes accounts.google.com and antigravity.google over generic URLs and strips ANSI", () => {
    const output =
      "Docs: https://example.com/help\nLink: \x1B[36mhttps://accounts.google.com/o/oauth2/auth?foo=bar\x1B[0m.\n";
    expect(extractAuthUrl(output)).toBe(
      "https://accounts.google.com/o/oauth2/auth?foo=bar",
    );
    expect(
      extractAuthUrl("Visit https://antigravity.google/auth/login)"),
    ).toBe("https://antigravity.google/auth/login");
    expect(extractAuthUrl("No links here")).toBeUndefined();
  });
});

describe("parseSignedInAccount", () => {
  it("parses email from agy login --status output", () => {
    expect(
      parseSignedInAccount("Signed in as alice@example.com (Google OAuth).\n"),
    ).toBe("alice@example.com");
    expect(
      parseSignedInAccount("\x1B[32mSigned in as bob@company.org.\x1B[0m"),
    ).toBe("bob@company.org");
    expect(parseSignedInAccount("Not signed in.")).toBeUndefined();
  });
});

describe("AuthManager", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs browser login flow, extracts URL without auto-opening duplicate tab, and recovers on exit 0", async () => {
    const child = new FakeChildProcess();
    const spawnCalls: Array<{ command: string; args: readonly string[] }> = [];
    const spawn: AuthSpawnFn = (command, args) => {
      spawnCalls.push({ command, args });
      return child;
    };
    const openExternal = vi.fn(async () => true);
    const onAuthenticated = vi.fn(async () => undefined);
    const execFile: AuthExecFileFn = vi.fn(async () => ({
      stdout: "Signed in as alice@example.com (Google OAuth).\n",
      stderr: "",
      exitCode: 0,
    }));

    const manager = new AuthManager({
      resolveBinary: () => "/usr/local/bin/agy",
      buildEnv: () => ({ PATH: "/usr/local/bin" }),
      spawn,
      execFile,
      openExternal,
      onAuthenticated,
      platform: "linux",
    });

    const states: AuthUiState[] = [];
    manager.onDidChangeState((s) => states.push(s));

    manager.startLogin("browser");
    expect(spawnCalls).toEqual([
      { command: "/usr/local/bin/agy", args: ["login"] },
    ]);
    expect(manager.getState()).toEqual({
      status: "waiting",
      mode: "browser",
      message: "Opening your browser to sign in...",
    });

    const oauthUrl =
      "https://accounts.google.com/o/oauth2/auth?client_id=abc&redirect_uri=http%3A%2F%2Flocalhost%3A9999%2Fauth%2Fcallback";
    child.stdout.write(
      `Opening your browser to sign in with Google...\n  ${oauthUrl}\n`,
    );
    await flushMicrotasks();

    expect(manager.getState()).toMatchObject({
      status: "waiting",
      mode: "browser",
      url: oauthUrl,
    });
    expect(openExternal).not.toHaveBeenCalled();

    // markRequired must not overwrite an active waiting flow.
    manager.markRequired("Authentication required");
    expect(manager.getState().status).toBe("waiting");

    child.emit("exit", 0, null);
    await flushMicrotasks();

    expect(manager.getState()).toEqual({
      status: "idle",
      account: "alice@example.com",
    });
    expect(onAuthenticated).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toEqual({
      status: "idle",
      account: "alice@example.com",
    });
    manager.dispose();
  });

  it("runs code login flow (--no-browser), auto-opens URL once, writes code to stdin, and recovers on exit 0", async () => {
    const child = new FakeChildProcess();
    const spawnCalls: Array<{ command: string; args: readonly string[] }> = [];
    const spawn: AuthSpawnFn = (command, args) => {
      spawnCalls.push({ command, args });
      return child;
    };
    const openExternal = vi.fn(async () => true);
    const onAuthenticated = vi.fn(async () => undefined);
    const execFile: AuthExecFileFn = vi.fn(async () => ({
      stdout: "",
      stderr: "",
      exitCode: 1,
    }));

    const manager = new AuthManager({
      resolveBinary: () => "agy",
      buildEnv: () => ({}),
      spawn,
      execFile,
      openExternal,
      onAuthenticated,
      platform: "linux",
    });

    manager.startLogin("code");
    expect(spawnCalls).toEqual([{ command: "agy", args: ["login", "--no-browser"] }]);

    const oauthUrl = "https://accounts.google.com/o/oauth2/auth?mode=manual";
    child.stdout.write(
      `Open this URL in a browser to sign in with Google:\n  ${oauthUrl}\nPaste the authorization code:\n`,
    );
    child.stdout.write("Waiting for code...\n");
    await flushMicrotasks();

    expect(manager.getState()).toMatchObject({
      status: "waiting",
      mode: "code",
      url: oauthUrl,
    });
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith(oauthUrl);

    const submitted = manager.submitCode("  4/0A-secret-code  ");
    expect(submitted).toBe(true);
    expect(child.stdinWritten).toBe("4/0A-secret-code\n");
    expect(manager.getState()).toMatchObject({
      status: "waiting",
      mode: "code",
      url: oauthUrl,
    });

    child.stdout.write("Signed in as dev@example.com (Google OAuth).\n");
    child.emit("exit", 0, null);
    await flushMicrotasks();

    expect(manager.getState()).toEqual({
      status: "idle",
      account: "dev@example.com",
    });
    expect(onAuthenticated).toHaveBeenCalledTimes(1);
    expect(execFile).not.toHaveBeenCalled();
    manager.dispose();
  });

  it("errors cleanly when submitCode is called with no active code login", () => {
    const manager = new AuthManager({
      resolveBinary: () => "agy",
      buildEnv: () => ({}),
    });

    expect(manager.submitCode("abc123")).toBe(false);
    expect(manager.getState()).toMatchObject({
      status: "error",
      mode: "code",
    });
    manager.dispose();
  });

  it("kills child process on cancelLogin and ignores subsequent non-zero exit", async () => {
    const child = new FakeChildProcess();
    const onAuthenticated = vi.fn();
    const manager = new AuthManager({
      resolveBinary: () => "agy",
      buildEnv: () => ({}),
      spawn: () => child,
      onAuthenticated,
      platform: "linux",
    });

    manager.startLogin("browser");
    manager.cancelLogin();

    expect(child.killCalls).toBe(1);
    expect(manager.getState()).toEqual({ status: "required" });

    child.stderr.write("Process terminated\n");
    child.emit("exit", 1, "SIGTERM");
    await flushMicrotasks();

    expect(manager.getState()).toEqual({ status: "required" });
    expect(onAuthenticated).not.toHaveBeenCalled();
    manager.dispose();
  });

  it("transitions to error state on non-zero exit", async () => {
    const child = new FakeChildProcess();
    const onAuthenticated = vi.fn();
    const manager = new AuthManager({
      resolveBinary: () => "agy",
      buildEnv: () => ({}),
      spawn: () => child,
      onAuthenticated,
      platform: "linux",
    });

    manager.startLogin("code");
    child.stderr.write("Error: invalid_grant authorization code expired\n");
    child.emit("exit", 1, null);
    await flushMicrotasks();

    expect(manager.getState()).toEqual({
      status: "error",
      mode: "code",
      message: "Error: invalid_grant authorization code expired",
    });
    expect(onAuthenticated).not.toHaveBeenCalled();
    manager.dispose();
  });

  it("kills hung login process on timeout", () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess();
    const manager = new AuthManager({
      resolveBinary: () => "agy",
      buildEnv: () => ({}),
      spawn: () => child,
      loginTimeoutMs: 5_000,
      platform: "linux",
    });

    manager.startLogin("browser");
    vi.advanceTimersByTime(5_000);

    expect(child.killCalls).toBe(1);
    expect(manager.getState()).toEqual({
      status: "error",
      mode: "browser",
      message: "Sign-in timed out. Please try again.",
    });
    manager.dispose();
  });

  it("checkStatus sets required on non-zero exit and recovers on exit 0", async () => {
    const onAuthenticated = vi.fn(async () => undefined);
    let signedIn = false;
    const execFile: AuthExecFileFn = vi.fn(async () =>
      signedIn
        ? {
            stdout: "Signed in as ok@example.com (Google OAuth).\n",
            stderr: "",
            exitCode: 0,
          }
        : {
            stdout: "Not signed in.\n",
            stderr: "",
            exitCode: 1,
          },
    );

    const manager = new AuthManager({
      resolveBinary: () => "agy",
      buildEnv: () => ({}),
      execFile,
      onAuthenticated,
      platform: "linux",
    });

    const first = await manager.checkStatus();
    expect(first).toEqual({
      status: "required",
      message: "Not signed in to Antigravity.",
    });
    expect(onAuthenticated).not.toHaveBeenCalled();

    signedIn = true;
    const second = await manager.checkStatus();
    expect(second).toEqual({
      status: "idle",
      account: "ok@example.com",
    });
    expect(onAuthenticated).toHaveBeenCalledTimes(1);

    // Calling checkStatus again while already idle does not re-trigger recovery.
    await manager.checkStatus();
    expect(onAuthenticated).toHaveBeenCalledTimes(1);
    manager.dispose();
  });
});
