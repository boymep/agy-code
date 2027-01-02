import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  AcpClient,
  parseJsonRpcLine,
  parseTurnUsage,
  type AcpSessionUpdateEvent,
  type AcpTransport,
  type JsonRpcMessage,
} from "../acp";
import { normalizeAcpCwd } from "../proxy";
import type { ServerStatus } from "../types";

interface MockServer {
  transport: AcpTransport;
  received: JsonRpcMessage[];
  sendToClient: (msg: JsonRpcMessage) => void;
  waitForResponse: (id: string | number) => Promise<JsonRpcMessage>;
  onClientMessage: (handler: (msg: JsonRpcMessage) => void) => void;
}

function createMockServer(): MockServer {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const received: JsonRpcMessage[] = [];
  const handlers: Array<(msg: JsonRpcMessage) => void> = [];
  const responseWaiters = new Map<string, (msg: JsonRpcMessage) => void>();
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
        received.push(msg);
        if (msg.id !== undefined && !msg.method) {
          const key = String(msg.id);
          const waiter = responseWaiters.get(key);
          if (waiter) {
            responseWaiters.delete(key);
            waiter(msg);
          }
        }
        for (const handler of handlers) {
          handler(msg);
        }
      }
      idx = buffer.indexOf("\n");
    }
  });

  const sendToClient = (msg: JsonRpcMessage) => {
    serverToClient.write(`${JSON.stringify(msg)}\n`);
  };

  const waitForResponse = (id: string | number) =>
    new Promise<JsonRpcMessage>((resolve) => {
      responseWaiters.set(String(id), resolve);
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
    received,
    sendToClient,
    waitForResponse,
    onClientMessage: (handler) => handlers.push(handler),
  };
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("parseJsonRpcLine", () => {
  it("parses valid JSON objects and rejects invalid lines", () => {
    expect(parseJsonRpcLine("")).toBeNull();
    expect(parseJsonRpcLine("not json")).toBeNull();
    expect(parseJsonRpcLine("[1, 2, 3]")).toBeNull();
    expect(parseJsonRpcLine('{"jsonrpc":"2.0","id":1}')).toEqual({
      jsonrpc: "2.0",
      id: 1,
    });
  });
});

describe("normalizeAcpCwd", () => {
  it("normalizes POSIX-style and URL-encoded Windows drive paths on win32", () => {
    expect(normalizeAcpCwd("/e:/Frontend/moex", "win32")).toBe(
      "e:\\Frontend\\moex",
    );
    expect(normalizeAcpCwd("/e%3A/Frontend/moex", "win32")).toBe(
      "e:\\Frontend\\moex",
    );
    expect(normalizeAcpCwd("/E%3a/Frontend/moex/", "win32")).toBe(
      "E:\\Frontend\\moex",
    );
    expect(normalizeAcpCwd("E:\\Frontend\\moex", "win32")).toBe(
      "E:\\Frontend\\moex",
    );
    expect(normalizeAcpCwd("/e:", "win32")).toBe("e:\\");
    expect(normalizeAcpCwd("/e%3A/", "win32")).toBe("e:\\");
    expect(normalizeAcpCwd("   ", "win32")).toBe("");
  });

  it("leaves POSIX paths untouched on non-Windows platforms", () => {
    expect(normalizeAcpCwd("/Users/alice/repo", "darwin")).toBe(
      "/Users/alice/repo",
    );
    expect(normalizeAcpCwd("/e:/Frontend/moex", "linux")).toBe(
      "/e:/Frontend/moex",
    );
  });
});

describe("AcpClient", () => {
  it("handles initialize, session/new, session/list, and status updates", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: { protocolVersion: 1 },
        });
      } else if (msg.method === "session/new") {
        server.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            sessionId: "sess-1",
            modes: {
              currentModeId: "default",
              availableModes: [
                { id: "default", name: "Default" },
                { id: "auto", name: "Auto" },
              ],
            },
            configOptions: [
              {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: "gemini-2.5-pro",
                options: [
                  { value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
                ],
              },
            ],
          },
        });
      } else if (msg.method === "session/list") {
        server.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            sessions: [
              {
                sessionId: "sess-1",
                cwd: "/repo",
                title: "Fix bug",
                updatedAt: "2026-12-04T12:00:00Z",
              },
            ],
          },
        });
      }
    });

    const statuses: ServerStatus[] = [];
    const client = new AcpClient({ createTransport: () => server.transport });
    client.onStatus((s) => statuses.push(s));

    const created = await client.newSession("/repo");
    expect(created.sessionId).toBe("sess-1");
    expect(created.currentModeId).toBe("default");
    expect(created.modes).toHaveLength(2);
    expect(created.configOptions[0].currentValue).toBe("gemini-2.5-pro");

    const listed = await client.listSessions("/repo");
    expect(listed).toEqual([
      {
        sessionId: "sess-1",
        cwd: "/repo",
        title: "Fix bug",
        updatedAt: "2026-12-04T12:00:00Z",
      },
    ]);

    const initMsg = server.received.find((m) => m.method === "initialize");
    expect(initMsg?.params).toEqual({
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true,
        elicitation: { form: {} },
      },
    });
    expect(statuses).toEqual(["starting", "ready"]);
    client.dispose();
  });

  it("streams session/update notifications, handles prompt and cancel", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      } else if (msg.method === "session/prompt") {
        server.sendToClient({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "sess-2",
            update: {
              sessionUpdate: "agent_thought_chunk",
              content: { type: "text", text: "Thinking..." },
            },
          },
        });
        server.sendToClient({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "sess-2",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Hello!" },
            },
          },
        });
        server.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: { stopReason: "end_turn" },
        });
      }
    });

    const updates: AcpSessionUpdateEvent[] = [];
    const client = new AcpClient({ createTransport: () => server.transport });
    client.onUpdate((e) => updates.push(e));

    const res = await client.prompt("sess-2", [{ type: "text", text: "Hi" }]);
    expect(res.stopReason).toBe("end_turn");
    expect(updates).toHaveLength(2);
    expect(updates[0].update.sessionUpdate).toBe("agent_thought_chunk");
    expect(updates[1].update.sessionUpdate).toBe("agent_message_chunk");

    client.cancel("sess-2");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const cancelMsg = server.received.find((m) => m.method === "session/cancel");
    expect(cancelMsg).toEqual({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: "sess-2" },
    });
    expect(cancelMsg?.id).toBeUndefined();
    client.dispose();
  });

  it("round-trips session/request_permission, fs/read_text_file, fs/write_text_file, and unknown method -32601", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const client = new AcpClient({ createTransport: () => server.transport });
    client.onPermission((req) => {
      if (req.requestId === "perm-1") {
        req.resolve({ outcome: "selected", optionId: "allow_once" });
      } else {
        req.resolve({ outcome: "cancelled" });
      }
    });

    await client.ensureStarted();

    const permPromise = server.waitForResponse("perm-1");
    server.sendToClient({
      jsonrpc: "2.0",
      id: "perm-1",
      method: "session/request_permission",
      params: {
        sessionId: "sess-3",
        toolCall: { toolCallId: "tc-1", title: "Run shell command" },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        ],
      },
    });
    const permRes = await permPromise;
    expect(permRes.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });

    const cancelPermPromise = server.waitForResponse("perm-2");
    server.sendToClient({
      jsonrpc: "2.0",
      id: "perm-2",
      method: "session/request_permission",
      params: {
        sessionId: "sess-3",
        title: "Write file",
        options: [],
      },
    });
    const cancelPermRes = await cancelPermPromise;
    expect(cancelPermRes.result).toEqual({
      outcome: { outcome: "cancelled" },
    });

    const dir = mkdtempSync(join(tmpdir(), "agy-acp-fs-"));
    tempDirs.push(dir);
    const readTarget = join(dir, "sample.txt");
    writeFileSync(readTarget, "line1\nline2\nline3\nline4", "utf8");

    const readPromise = server.waitForResponse("fs-read");
    server.sendToClient({
      jsonrpc: "2.0",
      id: "fs-read",
      method: "fs/read_text_file",
      params: { path: readTarget, line: 2, limit: 2 },
    });
    const readRes = await readPromise;
    expect(readRes.result).toEqual({ content: "line2\nline3" });

    const writeTarget = join(dir, "nested", "out.txt");
    const writePromise = server.waitForResponse("fs-write");
    server.sendToClient({
      jsonrpc: "2.0",
      id: "fs-write",
      method: "fs/write_text_file",
      params: { path: writeTarget, content: "saved!" },
    });
    const writeRes = await writePromise;
    expect(writeRes.result).toEqual({});
    expect(readFileSync(writeTarget, "utf8")).toBe("saved!");

    const unknownPromise = server.waitForResponse("unk-1");
    server.sendToClient({
      jsonrpc: "2.0",
      id: "unk-1",
      method: "unknown/method",
      params: {},
    });
    const unknownRes = await unknownPromise;
    expect(unknownRes.error?.code).toBe(-32601);

    client.dispose();
  });

  it("falls back to session/resume if session/load fails", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      } else if (msg.method === "session/load") {
        server.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: "not supported" },
        });
      } else if (msg.method === "session/resume") {
        server.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            modes: {
              currentModeId: "auto",
              availableModes: [{ id: "auto", name: "Auto" }],
            },
          },
        });
      }
    });

    const client = new AcpClient({ createTransport: () => server.transport });
    const loaded = await client.loadSession("sess-old", "/repo");
    expect(loaded.sessionId).toBe("sess-old");
    expect(loaded.currentModeId).toBe("auto");
    client.dispose();
  });

  it("round-trips elicitation/create for accept, decline, cancel, unsupported mode, and missing listener", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const client = new AcpClient({ createTransport: () => server.transport });
    await client.ensureStarted();

    const noListenerPromise = server.waitForResponse("elicit-0");
    server.sendToClient({
      jsonrpc: "2.0",
      id: "elicit-0",
      method: "elicitation/create",
      params: {
        sessionId: "sess-1",
        mode: "form",
        message: "The agent has a question.",
        requestedSchema: { type: "object", properties: {} },
      },
    });
    expect((await noListenerPromise).result).toEqual({ action: "cancel" });

    const unsupportedPromise = server.waitForResponse("elicit-url");
    server.sendToClient({
      jsonrpc: "2.0",
      id: "elicit-url",
      method: "elicitation/create",
      params: {
        sessionId: "sess-1",
        mode: "url",
        message: "Open URL",
        requestedSchema: { type: "object", properties: {} },
      },
    });
    expect((await unsupportedPromise).error?.code).toBe(-32602);

    const receivedToolCallIds: Array<string | undefined> = [];
    client.onElicitation((req) => {
      receivedToolCallIds.push(req.toolCallId);
      if (req.requestId === "elicit-accept") {
        req.resolve({
          action: "accept",
          content: {
            q0: "opt_pg",
            q1: ["opt_a", "opt_b"],
            q1_other: "extra note",
          },
        });
      } else if (req.requestId === "elicit-decline") {
        req.resolve({ action: "decline" });
      } else {
        req.resolve({ action: "cancel" });
      }
    });

    const acceptPromise = server.waitForResponse("elicit-accept");
    server.sendToClient({
      jsonrpc: "2.0",
      id: "elicit-accept",
      method: "elicitation/create",
      params: {
        sessionId: "sess-1",
        toolCallId: "tc-ask-1",
        mode: "form",
        message: "The agent has 2 questions.",
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              type: "string",
              title: "Which database?",
              oneOf: [
                { const: "opt_pg", title: "PostgreSQL" },
                { const: "opt_sq", title: "SQLite" },
              ],
            },
            q1: {
              type: "array",
              title: "Features?",
              items: {
                anyOf: [
                  { const: "opt_a", title: "Auth" },
                  { const: "opt_b", title: "Billing" },
                ],
              },
            },
            q1_other: {
              type: "string",
              title: "Other",
              description: "Optional free-form answer",
            },
          },
          required: ["q0"],
        },
      },
    });
    expect((await acceptPromise).result).toEqual({
      action: "accept",
      content: {
        q0: "opt_pg",
        q1: ["opt_a", "opt_b"],
        q1_other: "extra note",
      },
    });
    expect(receivedToolCallIds).toEqual(["tc-ask-1"]);

    const declinePromise = server.waitForResponse("elicit-decline");
    server.sendToClient({
      jsonrpc: "2.0",
      id: "elicit-decline",
      method: "elicitation/create",
      params: {
        sessionId: "sess-1",
        mode: "form",
        message: "Confirm?",
        requestedSchema: { type: "object", properties: {} },
      },
    });
    expect((await declinePromise).result).toEqual({ action: "decline" });

    const cancelPromise = server.waitForResponse("elicit-cancel");
    server.sendToClient({
      jsonrpc: "2.0",
      id: "elicit-cancel",
      method: "elicitation/create",
      params: {
        sessionId: "sess-1",
        mode: "form",
        message: "Confirm?",
        requestedSchema: { type: "object", properties: {} },
      },
    });
    expect((await cancelPromise).result).toEqual({ action: "cancel" });

    client.dispose();
  });

  it("cleans up pending elicitation promises when client disposes", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const client = new AcpClient({ createTransport: () => server.transport });
    let capturedResolve: ((res: { action: "cancel" }) => void) | undefined;
    client.onElicitation((req) => {
      capturedResolve = req.resolve;
    });

    await client.ensureStarted();
    server.sendToClient({
      jsonrpc: "2.0",
      id: "elicit-pending",
      method: "elicitation/create",
      params: {
        sessionId: "sess-1",
        mode: "form",
        message: "Pending question",
        requestedSchema: { type: "object", properties: {} },
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(capturedResolve).toBeDefined();

    client.dispose();
    expect(() => capturedResolve?.({ action: "cancel" })).not.toThrow();
  });

  it("normalizes Windows session/list cwd values", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      } else if (msg.method === "session/list") {
        server.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            sessions: [
              {
                sessionId: "sess-win-1",
                cwd: "/e:/Frontend/moex",
                title: "Slash drive",
                updatedAt: "2026-12-04T12:00:00Z",
              },
              {
                sessionId: "sess-win-2",
                cwd: "/e%3A/Frontend/moex",
                title: "Encoded drive",
                updatedAt: "2026-12-04T12:01:00Z",
              },
            ],
          },
        });
      }
    });

    const originalDescriptor = Object.getOwnPropertyDescriptor(
      process,
      "platform",
    );
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    const client = new AcpClient({ createTransport: () => server.transport });
    try {
      const listed = await client.listSessions("E:\\Frontend\\moex");
      expect(listed.map((item) => item.cwd)).toEqual([
        "e:\\Frontend\\moex",
        "e:\\Frontend\\moex",
      ]);
    } finally {
      client.dispose();
      if (originalDescriptor) {
        Object.defineProperty(process, "platform", originalDescriptor);
      }
    }
  });

  it("restarts cleanly during an in-flight ensureStarted without killing the new transport", async () => {
    const server1 = createMockServer();
    const server2 = createMockServer();
    let server1InitId: string | number | undefined;
    server1.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server1InitId = msg.id;
      }
    });
    server2.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server2.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      } else if (msg.method === "session/list") {
        server2.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: { sessions: [] },
        });
      }
    });

    const servers = [server1, server2];
    let index = 0;
    const client = new AcpClient({
      createTransport: () => servers[index++].transport,
    });

    const firstStart = client.ensureStarted();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(server1InitId).toBeDefined();

    const restartPromise = client.restart();
    const concurrentStart = client.ensureStarted();
    await expect(firstStart).rejects.toThrow(/stopped/i);
    await expect(restartPromise).resolves.toBeUndefined();
    await expect(concurrentStart).resolves.toBeUndefined();

    expect(client.getStatus()).toBe("ready");
    expect(await client.listSessions("/repo")).toEqual([]);
    client.dispose();
  });

  it("drops stale permission, fs/read_text_file, and fs/write_text_file responses after restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-acp-stale-"));
    tempDirs.push(dir);
    const readTarget = join(dir, "sample.txt");
    writeFileSync(readTarget, "hello world", "utf8");
    const writeTarget = join(dir, "out.txt");

    const server1 = createMockServer();
    const server2 = createMockServer();
    const respondInit = (server: MockServer) => {
      server.onClientMessage((msg) => {
        if (msg.method === "initialize") {
          server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
        }
      });
    };
    respondInit(server1);
    respondInit(server2);

    const servers = [server1, server2];
    let index = 0;
    const client = new AcpClient({
      createTransport: () => servers[index++].transport,
    });

    let resolvePerm:
      | ((outcome: { outcome: "selected"; optionId: string }) => void)
      | undefined;
    client.onPermission((req) => {
      resolvePerm = req.resolve;
    });

    await client.ensureStarted();

    server1.sendToClient({
      jsonrpc: "2.0",
      id: "perm-stale",
      method: "session/request_permission",
      params: {
        sessionId: "sess-1",
        title: "Run command",
        options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }],
      },
    });
    server1.sendToClient({
      jsonrpc: "2.0",
      id: "fs-read-stale",
      method: "fs/read_text_file",
      params: { path: readTarget },
    });
    server1.sendToClient({
      jsonrpc: "2.0",
      id: "fs-write-stale",
      method: "fs/write_text_file",
      params: { path: writeTarget, content: "written" },
    });

    await client.restart();
    resolvePerm?.({ outcome: "selected", optionId: "allow_once" });
    await new Promise((resolve) => setTimeout(resolve, 30));

    const leaked = server2.received.filter(
      (m) =>
        m.id === "perm-stale" ||
        m.id === "fs-read-stale" ||
        m.id === "fs-write-stale",
    );
    expect(leaked).toEqual([]);
    client.dispose();
  });

  it("cancels pending permission handlers on dispose", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const client = new AcpClient({ createTransport: () => server.transport });
    let capturedResolve:
      | ((outcome: { outcome: "selected"; optionId: string }) => void)
      | undefined;
    client.onPermission((req) => {
      capturedResolve = req.resolve;
    });

    await client.ensureStarted();
    server.sendToClient({
      jsonrpc: "2.0",
      id: "perm-pending",
      method: "session/request_permission",
      params: {
        sessionId: "sess-1",
        title: "Pending permission",
        options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }],
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(capturedResolve).toBeDefined();

    const receivedBefore = server.received.length;
    client.dispose();
    expect(() =>
      capturedResolve?.({ outcome: "selected", optionId: "allow_once" }),
    ).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(server.received.length).toBe(receivedBefore);
  });

  it("logs non-JSON stdout lines instead of silently dropping them", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const logs: string[] = [];
    const client = new AcpClient({
      createTransport: () => server.transport,
      log: (line) => logs.push(line),
    });
    const updates: AcpSessionUpdateEvent[] = [];
    client.onUpdate((event) => updates.push(event));

    await client.ensureStarted();
    logs.length = 0;

    const stdout = server.transport.input as PassThrough;
    stdout.write("\n   \r\n");
    stdout.write("unexpected stdout banner\n");
    stdout.write(`${"x".repeat(250)}\n`);
    server.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess-1",
        update: { sessionUpdate: "agent_message_chunk", content: "ok" },
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(logs).toEqual([
      "[stdout] Ignored non-JSON line: unexpected stdout banner",
      `[stdout] Ignored non-JSON line: ${"x".repeat(200)}…`,
    ]);
    expect(updates).toHaveLength(1);
    client.dispose();
  });

  it("handles synchronous stdin write errors without leaving pending requests hung or throwing on cancel", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const statuses: Array<{ status: ServerStatus; message?: string }> = [];
    const client = new AcpClient({ createTransport: () => server.transport });
    client.onStatus((status, message) => statuses.push({ status, message }));

    await client.ensureStarted();
    expect(client.isAlive()).toBe(true);

    server.transport.output.write = (() => {
      throw new Error("write EPIPE");
    }) as typeof server.transport.output.write;

    await expect(
      client.prompt("sess-1", [{ type: "text", text: "hello" }]),
    ).rejects.toThrow(/EPIPE|stdin/i);
    expect(client.getStatus()).toBe("error");
    expect(client.isAlive()).toBe(false);
    expect(statuses.at(-1)?.status).toBe("error");
    expect(() => client.cancel("sess-1")).not.toThrow();
    client.dispose();
  });

  it("rejects in-flight prompt cleanly on async stdin error and prevents uncaught error events", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const statuses: ServerStatus[] = [];
    const client = new AcpClient({ createTransport: () => server.transport });
    client.onStatus((s) => statuses.push(s));

    await client.ensureStarted();
    const promptPromise = client.prompt("sess-1", [
      { type: "text", text: "long turn" },
    ]);

    await new Promise((resolve) => setTimeout(resolve, 10));
    server.transport.output.emit("error", new Error("broken pipe"));

    await expect(promptPromise).rejects.toThrow(/broken pipe/i);
    expect(client.getStatus()).toBe("error");
    expect(client.isAlive()).toBe(false);
    expect(statuses).toEqual(["starting", "ready", "error"]);
    client.dispose();
  });

  it("rejects pending prompt, listSessions, and loadSession cleanly on unexpected exit or stdout close without masking crash in loadSession", async () => {
    let exitCb:
      | ((code: number | null, signal: NodeJS.Signals | null) => void)
      | undefined;
    const server1 = createMockServer();
    server1.transport.onExit = (cb) => {
      exitCb = cb;
    };
    server1.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server1.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const server2 = createMockServer();
    server2.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server2.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      } else if (msg.method === "session/list") {
        server2.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: { sessions: [] },
        });
      }
    });

    const servers = [server1, server2];
    let idx = 0;
    const client = new AcpClient({
      createTransport: () => servers[idx++].transport,
    });

    await client.ensureStarted();

    const promptPromise = client.prompt("sess-1", [
      { type: "text", text: "working" },
    ]);
    const listPromise = client.listSessions("/repo");
    const loadPromise = client.loadSession("sess-1", "/repo");

    await new Promise((resolve) => setTimeout(resolve, 10));
    exitCb?.(1, null);

    await expect(promptPromise).rejects.toThrow(/exited \(code=1/i);
    await expect(listPromise).rejects.toThrow(/exited \(code=1/i);
    await expect(loadPromise).rejects.toThrow(/exited \(code=1/i);
    expect(
      server1.received.filter((m) => m.method === "session/resume"),
    ).toHaveLength(0);
    expect(client.getStatus()).toBe("error");
    expect(client.isAlive()).toBe(false);

    // Recovers cleanly with a fresh transport on next call
    expect(await client.listSessions("/repo")).toEqual([]);
    expect(client.isAlive()).toBe(true);

    // Unexpected stdout EOF without onExit also rejects in-flight prompt
    const prompt2 = client.prompt("sess-1", [{ type: "text", text: "again" }]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    (server2.transport.input as PassThrough).end();
    await expect(prompt2).rejects.toThrow(/stdout.*closed/i);
    expect(client.getStatus()).toBe("error");
    client.dispose();
  });

  it("rejects without throwing when stdin is already ended or destroyed before cancel or write", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const client = new AcpClient({ createTransport: () => server.transport });
    await client.ensureStarted();

    server.transport.output.destroy();
    expect(() => client.cancel("sess-1")).not.toThrow();
    expect(client.getStatus()).toBe("error");
    client.dispose();
  });

  it("preserves mcpServers across newSession, loadSession, and session/resume fallback", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      } else if (msg.method === "session/new") {
        server.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: { sessionId: "sess-mcp" },
        });
      } else if (msg.method === "session/load") {
        const params = msg.params as { sessionId?: string };
        if (params.sessionId === "sess-resume-mcp") {
          server.sendToClient({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: "not supported" },
          });
        } else {
          server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
        }
      } else if (msg.method === "session/resume") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const configuredServers = [
      { name: "git", command: "git-mcp", args: [] },
    ];
    const overrideServers = [
      { name: "custom", url: "https://mcp.example.test" },
    ];

    const client = new AcpClient({
      createTransport: () => server.transport,
      getMcpServers: () => configuredServers,
    });

    await client.newSession("/repo");
    await client.loadSession("sess-mcp", "/repo");
    await client.loadSession("sess-resume-mcp", "/repo", {
      mcpServers: overrideServers,
    });

    const newMsg = server.received.find((m) => m.method === "session/new");
    expect(newMsg?.params).toEqual({
      cwd: "/repo",
      mcpServers: configuredServers,
    });

    const loadMsgs = server.received.filter((m) => m.method === "session/load");
    expect(loadMsgs[0]?.params).toEqual({
      sessionId: "sess-mcp",
      cwd: "/repo",
      mcpServers: configuredServers,
    });
    expect(loadMsgs[1]?.params).toEqual({
      sessionId: "sess-resume-mcp",
      cwd: "/repo",
      mcpServers: overrideServers,
    });

    const resumeMsg = server.received.find(
      (m) => m.method === "session/resume",
    );
    expect(resumeMsg?.params).toEqual({
      sessionId: "sess-resume-mcp",
      cwd: "/repo",
      mcpServers: overrideServers,
    });
    client.dispose();
  });

  it("remembers mcpServers passed to newSession when reloading that session after restart", async () => {
    const server1 = createMockServer();
    const server2 = createMockServer();
    for (const server of [server1, server2]) {
      server.onClientMessage((msg) => {
        if (msg.method === "initialize") {
          server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else if (msg.method === "session/new") {
          server.sendToClient({
            jsonrpc: "2.0",
            id: msg.id,
            result: { sessionId: "sess-sticky" },
          });
        } else if (msg.method === "session/load") {
          server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
        }
      });
    }

    const servers = [server1, server2];
    let idx = 0;
    const client = new AcpClient({
      createTransport: () => servers[idx++].transport,
    });

    const sessionServers = [{ name: "docs", command: "docs-mcp" }];
    await client.newSession("/repo", { mcpServers: sessionServers });
    await client.restart();
    await client.loadSession("sess-sticky", "/repo");

    const loadMsg = server2.received.find((m) => m.method === "session/load");
    expect(loadMsg?.params).toEqual({
      sessionId: "sess-sticky",
      cwd: "/repo",
      mcpServers: sessionServers,
    });
    client.dispose();
  });

  it("rejects in-flight prompt when stdin write callback reports an async error", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const client = new AcpClient({ createTransport: () => server.transport });
    await client.ensureStarted();

    server.transport.output.write = ((
      _chunk: unknown,
      cb?: (err?: Error | null) => void,
    ) => {
      setTimeout(() => cb?.(new Error("async EPIPE")), 5);
      return true;
    }) as typeof server.transport.output.write;

    await expect(
      client.prompt("sess-1", [{ type: "text", text: "hi" }]),
    ).rejects.toThrow(/async EPIPE/i);
    expect(client.getStatus()).toBe("error");
    expect(client.isAlive()).toBe(false);
    client.dispose();
  });

  it("sends session/close when advertised by initialize and swallows RPC errors cleanly", async () => {
    const server = createMockServer();
    let closeCalls = 0;
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: {
              sessionCapabilities: { close: {} },
            },
          },
        });
      } else if (msg.method === "session/close") {
        closeCalls += 1;
        if (closeCalls === 1) {
          server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else {
          server.sendToClient({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32602, message: "session not open" },
          });
        }
      }
    });

    const client = new AcpClient({ createTransport: () => server.transport });
    await client.ensureStarted();

    await client.closeSession("sess-close-1");
    await expect(client.closeSession("sess-close-2")).resolves.toBeUndefined();

    const closeMsgs = server.received.filter((m) => m.method === "session/close");
    expect(closeMsgs.map((m) => m.params)).toEqual([
      { sessionId: "sess-close-1" },
      { sessionId: "sess-close-2" },
    ]);
    client.dispose();
  });

  it("no-ops closeSession when initialize does not advertise close capability", async () => {
    const server = createMockServer();
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: {
              sessionCapabilities: { list: {} },
            },
          },
        });
      }
    });

    const client = new AcpClient({ createTransport: () => server.transport });
    await client.ensureStarted();

    await client.closeSession("sess-noop");
    expect(server.received.filter((m) => m.method === "session/close")).toEqual(
      [],
    );
    client.dispose();
  });

  it("parses session/prompt usage across camelCase, snake_case, and ignores invalid values", async () => {
    expect(
      parseTurnUsage({
        inputTokens: 1200,
        outputTokens: 350,
        thoughtTokens: 480,
        cachedReadTokens: 900,
        cachedWriteTokens: 0,
        totalTokens: 2030,
      }),
    ).toEqual({
      inputTokens: 1200,
      outputTokens: 350,
      thoughtTokens: 480,
      cachedReadTokens: 900,
      cachedWriteTokens: 0,
      totalTokens: 2030,
    });

    expect(
      parseTurnUsage({
        input_tokens: 100,
        output_tokens: 50,
        thought_tokens: 25,
        cached_read_tokens: 10,
        cached_write_tokens: 5,
        total_tokens: 175,
      }),
    ).toEqual({
      inputTokens: 100,
      outputTokens: 50,
      thoughtTokens: 25,
      cachedReadTokens: 10,
      cachedWriteTokens: 5,
      totalTokens: 175,
    });

    expect(
      parseTurnUsage({
        thinkingTokens: 12,
        cacheReadTokens: 34,
        cacheWriteTokens: 56,
      }),
    ).toEqual({
      thoughtTokens: 12,
      cachedReadTokens: 34,
      cachedWriteTokens: 56,
    });

    expect(
      parseTurnUsage({
        thinking_tokens: 11,
        cache_read_tokens: 22,
        cache_write_tokens: 33,
      }),
    ).toEqual({
      thoughtTokens: 11,
      cachedReadTokens: 22,
      cachedWriteTokens: 33,
    });

    expect(parseTurnUsage(null)).toBeUndefined();
    expect(parseTurnUsage(undefined)).toBeUndefined();
    expect(parseTurnUsage([])).toBeUndefined();
    expect(parseTurnUsage({})).toBeUndefined();
    expect(
      parseTurnUsage({
        inputTokens: -1,
        outputTokens: Number.NaN,
        thoughtTokens: Number.POSITIVE_INFINITY,
        totalTokens: "100",
      }),
    ).toBeUndefined();

    const server = createMockServer();
    let call = 0;
    server.onClientMessage((msg) => {
      if (msg.method === "initialize") {
        server.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      } else if (msg.method === "session/prompt") {
        call += 1;
        if (call === 1) {
          server.sendToClient({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              stopReason: "end_turn",
              usage: {
                inputTokens: 500,
                outputTokens: 120,
                thoughtTokens: 80,
                cachedReadTokens: 400,
                totalTokens: 700,
              },
            },
          });
        } else if (call === 2) {
          server.sendToClient({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              stopReason: "end_turn",
              usage: {
                input_tokens: 10,
                output_tokens: 20,
              },
            },
          });
        } else {
          server.sendToClient({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              stopReason: "end_turn",
              usage: { inputTokens: -5 },
            },
          });
        }
      }
    });

    const client = new AcpClient({ createTransport: () => server.transport });
    await client.ensureStarted();

    const r1 = await client.prompt("sess-u", [{ type: "text", text: "one" }]);
    expect(r1).toEqual({
      stopReason: "end_turn",
      usage: {
        inputTokens: 500,
        outputTokens: 120,
        thoughtTokens: 80,
        cachedReadTokens: 400,
        totalTokens: 700,
      },
    });

    const r2 = await client.prompt("sess-u", [{ type: "text", text: "two" }]);
    expect(r2).toEqual({
      stopReason: "end_turn",
      usage: { inputTokens: 10, outputTokens: 20 },
    });

    const r3 = await client.prompt("sess-u", [{ type: "text", text: "three" }]);
    expect(r3).toEqual({ stopReason: "end_turn" });
    expect("usage" in r3).toBe(false);

    client.dispose();
  });
});
