import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock, configState } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  configState: { binaryPath: "/mock/bin/agy" },
}));

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      get: (key: string, fallback?: unknown) =>
        key === "binaryPath" ? configState.binaryPath : fallback,
    }),
  },
}));

import { fetchQuota, parseQuotaOutput } from "../quota";

class FakeChildProcess extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  killSignals: Array<NodeJS.Signals | number | undefined> = [];

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killSignals.push(signal);
    return true;
  }
}

const REAL_PAYLOAD = JSON.stringify({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              window: "weekly",
              remaining_fraction: 0.23838669,
              reset_time: "2026-12-08T14:19:53Z",
              description: "Weekly Gemini quota",
            },
            {
              id: "gemini-5h",
              window: "5h",
              remaining_fraction: 0.76671516,
              reset_time: "2026-12-04T18:28:48Z",
              description: "5h Gemini quota",
            },
          ],
        },
        {
          name: "Claude Models",
          buckets: [
            {
              id: "claude-monthly",
              window: "monthly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "claude-weekly",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "claude-5h",
              window: "5h",
              remaining_fraction: 0.5,
              reset_time: "not-a-date",
            },
          ],
        },
      ],
    },
  },
});

describe("parseQuotaOutput", () => {
  it("parses real agy usage payload, sorts 5h before weekly, rounds percentages, and filters epoch reset times", () => {
    expect(parseQuotaOutput(REAL_PAYLOAD)).toEqual([
      {
        name: "Gemini Models",
        buckets: [
          {
            id: "gemini-5h",
            window: "5h",
            remainingPercent: 77,
            resetTime: "2026-12-04T18:28:48Z",
            description: "5h Gemini quota",
          },
          {
            id: "gemini-weekly",
            window: "weekly",
            remainingPercent: 24,
            resetTime: "2026-12-08T14:19:53Z",
            description: "Weekly Gemini quota",
          },
        ],
      },
      {
        name: "Claude Models",
        buckets: [
          {
            id: "claude-5h",
            window: "5h",
            remainingPercent: 50,
          },
          {
            id: "claude-weekly",
            window: "weekly",
            remainingPercent: 100,
          },
          {
            id: "claude-monthly",
            window: "monthly",
            remainingPercent: 100,
          },
        ],
      },
    ]);
  });

  it("extracts JSON surrounded by leading and trailing log lines", () => {
    const wrapped = `[info] using proxy\n${REAL_PAYLOAD}\n[info] done\n`;
    const groups = parseQuotaOutput(wrapped);
    expect(groups).toHaveLength(2);
    expect(groups[0].buckets[0].id).toBe("gemini-5h");
  });

  it("clamps remaining_fraction to 0..100", () => {
    const raw = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Edge",
              buckets: [
                { id: "low", window: "5h", remaining_fraction: -0.25 },
                { id: "high", window: "weekly", remaining_fraction: 1.4 },
              ],
            },
          ],
        },
      },
    });
    expect(parseQuotaOutput(raw)).toEqual([
      {
        name: "Edge",
        buckets: [
          { id: "low", window: "5h", remainingPercent: 0 },
          { id: "high", window: "weekly", remainingPercent: 100 },
        ],
      },
    ]);
  });

  it("returns empty array for empty, malformed, or unexpected payloads", () => {
    expect(parseQuotaOutput("")).toEqual([]);
    expect(parseQuotaOutput("   \n  ")).toEqual([]);
    expect(parseQuotaOutput("not json at all")).toEqual([]);
    expect(parseQuotaOutput("{ broken json")).toEqual([]);
    expect(parseQuotaOutput(JSON.stringify({ status: "ERROR" }))).toEqual([]);
  });
});

describe("fetchQuota", () => {
  beforeEach(() => {
    spawnMock.mockReset();
    configState.binaryPath = "/mock/bin/agy";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("spawns agy with -p /usage --output-format json and parses valid JSON response", async () => {
    const child = new FakeChildProcess();
    spawnMock.mockReturnValue(child);

    const promise = fetchQuota();
    child.stdout.end(REAL_PAYLOAD);
    child.stderr.end();
    child.emit("close", 0, null);

    const groups = await promise;
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock).toHaveBeenCalledWith(
      "/mock/bin/agy",
      ["-p", "/usage", "--output-format", "json"],
      expect.objectContaining({
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      }),
    );
    expect(groups).toHaveLength(2);
    expect(groups[0].name).toBe("Gemini Models");
    expect(groups[0].buckets[0].id).toBe("gemini-5h");
  });

  it("quotes Windows .cmd binary paths with spaces via cmd.exe /d /s /c without shell: true", async () => {
    const originalPlatform = process.platform;
    const originalComSpec = process.env.ComSpec;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    configState.binaryPath =
      "C:\\Users\\John Doe\\AppData\\Roaming\\npm\\agy.cmd";

    try {
      delete process.env.ComSpec;
      const child1 = new FakeChildProcess();
      spawnMock.mockReturnValueOnce(child1);

      const p1 = fetchQuota();
      child1.stdout.end(REAL_PAYLOAD);
      child1.stderr.end();
      child1.emit("close", 0, null);
      await p1;

      expect(spawnMock).toHaveBeenNthCalledWith(
        1,
        "cmd.exe",
        [
          "/d",
          "/s",
          "/c",
          '""C:\\Users\\John Doe\\AppData\\Roaming\\npm\\agy.cmd" -p "/usage" --output-format json"',
        ],
        expect.objectContaining({
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          windowsVerbatimArguments: true,
        }),
      );
      const opts1 = spawnMock.mock.calls[0][2] as Record<string, unknown>;
      expect(opts1.shell).toBeUndefined();

      process.env.ComSpec = "C:\\Windows\\System32\\cmd.exe";
      const child2 = new FakeChildProcess();
      spawnMock.mockReturnValueOnce(child2);

      const p2 = fetchQuota();
      child2.stdout.end(REAL_PAYLOAD);
      child2.stderr.end();
      child2.emit("close", 0, null);
      await p2;

      expect(spawnMock).toHaveBeenNthCalledWith(
        2,
        "C:\\Windows\\System32\\cmd.exe",
        [
          "/d",
          "/s",
          "/c",
          '""C:\\Users\\John Doe\\AppData\\Roaming\\npm\\agy.cmd" -p "/usage" --output-format json"',
        ],
        expect.objectContaining({
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          windowsVerbatimArguments: true,
        }),
      );
      const opts2 = spawnMock.mock.calls[1][2] as Record<string, unknown>;
      expect(opts2.shell).toBeUndefined();
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalComSpec === undefined) {
        delete process.env.ComSpec;
      } else {
        process.env.ComSpec = originalComSpec;
      }
    }
  });

  it("throws payload error, response, or fallback when status is ERROR or error is set", async () => {
    const child1 = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(child1);
    const p1 = fetchQuota();
    child1.stdout.end(
      JSON.stringify({
        status: "ERROR",
        error: "Not authenticated",
        response: "Please sign in",
      }),
    );
    child1.emit("close", 0, null);
    await expect(p1).rejects.toThrow("Not authenticated");

    const child2 = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(child2);
    const p2 = fetchQuota();
    child2.stdout.end(
      JSON.stringify({ status: "ERROR", response: "Session expired" }),
    );
    child2.emit("close", 0, null);
    await expect(p2).rejects.toThrow("Session expired");

    const child3 = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(child3);
    const p3 = fetchQuota();
    child3.stdout.end(JSON.stringify({ status: "ERROR" }));
    child3.emit("close", 0, null);
    await expect(p3).rejects.toThrow("Failed to load usage limits");
  });

  it("throws on empty, malformed, missing-groups, or empty-groups stdout", async () => {
    const childEmpty = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(childEmpty);
    const pEmpty = fetchQuota();
    childEmpty.stdout.end("");
    childEmpty.emit("close", 0, null);
    await expect(pEmpty).rejects.toThrow("Unexpected usage response from agy CLI");

    const childBad = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(childBad);
    const pBad = fetchQuota();
    childBad.stdout.end("not json at all");
    childBad.emit("close", 0, null);
    await expect(pBad).rejects.toThrow(
      "Unexpected usage response from agy CLI: not json at all",
    );

    const childNoGroups = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(childNoGroups);
    const pNoGroups = fetchQuota();
    childNoGroups.stdout.end(JSON.stringify({ status: "SUCCESS", command: {} }));
    childNoGroups.emit("close", 0, null);
    await expect(pNoGroups).rejects.toThrow("Unexpected usage response from agy CLI");

    const childEmptyGroups = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(childEmptyGroups);
    const pEmptyGroups = fetchQuota();
    childEmptyGroups.stdout.end(
      JSON.stringify({
        status: "SUCCESS",
        command: { name: "usage", data: { groups: [] } },
      }),
    );
    childEmptyGroups.emit("close", 0, null);
    await expect(pEmptyGroups).rejects.toThrow(
      "No usage limits returned by agy CLI",
    );
  });

  it("extracts clean error messages on non-zero exit (JSON stdout > stderr > stdout > exit code)", async () => {
    const childJson = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(childJson);
    const pJson = fetchQuota();
    childJson.stdout.end(
      JSON.stringify({ status: "ERROR", error: "Quota endpoint disabled" }),
    );
    childJson.stderr.end("noisy stderr warning");
    childJson.emit("close", 1, null);
    await expect(pJson).rejects.toThrow("Quota endpoint disabled");

    const childStderr = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(childStderr);
    const pStderr = fetchQuota();
    childStderr.stderr.end("  Error: unexpected argument\n");
    childStderr.emit("close", 2, null);
    await expect(pStderr).rejects.toThrow("Error: unexpected argument");

    const childStdout = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(childStdout);
    const pStdout = fetchQuota();
    childStdout.stdout.end("  plain failure message\n");
    childStdout.emit("close", 1, null);
    await expect(pStdout).rejects.toThrow("plain failure message");

    const childBare = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(childBare);
    const pBare = fetchQuota();
    childBare.emit("close", 42, null);
    await expect(pBare).rejects.toThrow("agy CLI exited with code 42");
  });

  it("formats ENOENT spawn errors cleanly", async () => {
    const child = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(child);

    const promise = fetchQuota();
    const err = Object.assign(new Error("spawn /mock/bin/agy ENOENT"), {
      code: "ENOENT",
    });
    child.emit("error", err);

    await expect(promise).rejects.toThrow(
      "Antigravity CLI (agy) not found (/mock/bin/agy)",
    );
  });

  it("rejects immediately without spawning if AbortSignal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(fetchQuota(undefined, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("kills child on mid-flight abort and escalates SIGTERM -> SIGKILL after 2s", async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(child);

    const controller = new AbortController();
    const promise = fetchQuota(undefined, controller.signal);

    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(child.killSignals).toEqual(["SIGTERM"]);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(child.killSignals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("cancels SIGKILL escalation if child closes after SIGTERM", async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(child);

    const controller = new AbortController();
    const promise = fetchQuota(undefined, controller.signal);

    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(child.killSignals).toEqual(["SIGTERM"]);

    child.emit("close", null, "SIGTERM");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(child.killSignals).toEqual(["SIGTERM"]);
  });

  it("times out after 30s with SIGTERM and escalates to SIGKILL after 2s", async () => {
    vi.useFakeTimers();
    const child = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(child);

    const promise = fetchQuota();
    const rejection = expect(promise).rejects.toThrow(
      "Timed out loading usage limits after 30s",
    );

    await vi.advanceTimersByTimeAsync(30_000);
    await rejection;
    expect(child.killSignals).toEqual(["SIGTERM"]);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(child.killSignals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("kills child and rejects when stdout exceeds QUOTA_MAX_BUFFER", async () => {
    const child = new FakeChildProcess();
    spawnMock.mockReturnValueOnce(child);

    const promise = fetchQuota();
    child.stdout.write(Buffer.alloc(1024 * 1024 + 1, "a"));

    await expect(promise).rejects.toThrow(
      "Usage output exceeded maximum buffer size",
    );
    expect(child.killSignals).toEqual(["SIGTERM"]);
    child.emit("close", null, "SIGTERM");
  });
});
