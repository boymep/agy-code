import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({}));

import { formatSlashNotice, formatTokens, parseSlashCommand } from "../chat";

describe("parseSlashCommand", () => {
  it("parses leading slash commands and normalizes to lowercase", () => {
    expect(parseSlashCommand("/compact")).toBe("/compact");
    expect(parseSlashCommand("/COMPACT")).toBe("/compact");
    expect(parseSlashCommand("/review staged changes")).toBe("/review");
    expect(parseSlashCommand("  /plan-v2_alpha\nnext line")).toBe(
      "/plan-v2_alpha",
    );
  });

  it("returns undefined for non-commands and file paths", () => {
    expect(parseSlashCommand("hello")).toBeUndefined();
    expect(parseSlashCommand("/Users/alice/file.ts")).toBeUndefined();
    expect(parseSlashCommand("/")).toBeUndefined();
    expect(parseSlashCommand("")).toBeUndefined();
  });
});

describe("formatTokens", () => {
  it("formats raw, thousand, and million token counts", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(512)).toBe("512");
    expect(formatTokens(1_000)).toBe("1K");
    expect(formatTokens(12_300)).toBe("12.3K");
    expect(formatTokens(10_040)).toBe("10K");
    expect(formatTokens(120_500)).toBe("121K");
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(1_500_000)).toBe("1.5M");
  });
});

describe("formatSlashNotice", () => {
  it("formats /compact with token delta", () => {
    expect(
      formatSlashNotice("/compact", {
        usageBefore: 48_000,
        usageAfter: 12_300,
      }),
    ).toEqual({
      text: "Context compacted (48K → 12.3K)",
      tone: "success",
    });
  });

  it("formats /compact without delta", () => {
    expect(
      formatSlashNotice("/compact", {
        usageBefore: 12_000,
        usageAfter: 12_000,
      }),
    ).toEqual({
      text: "Context compacted (12K)",
      tone: "success",
    });

    expect(formatSlashNotice("/compact", { usageAfter: 9_500 })).toEqual({
      text: "Context compacted (9.5K)",
      tone: "success",
    });

    expect(formatSlashNotice("/compact", {})).toEqual({
      text: "Context compacted",
      tone: "success",
    });
  });

  it("formats cancelled commands", () => {
    expect(
      formatSlashNotice("/compact", { stopReason: "cancelled" }),
    ).toEqual({
      text: "/compact cancelled",
      tone: "success",
    });
  });

  it("formats other completed slash commands", () => {
    expect(formatSlashNotice("/review", { stopReason: "end_turn" })).toEqual({
      text: "/review completed",
      tone: "success",
    });
  });

  it("formats failed slash commands with error tone", () => {
    expect(
      formatSlashNotice("/compact", { error: "Nothing to compact" }),
    ).toEqual({
      text: "/compact failed: Nothing to compact",
      tone: "error",
    });
  });
});
