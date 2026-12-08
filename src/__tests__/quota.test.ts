import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({}));

import { parseQuotaOutput } from "../quota";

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
