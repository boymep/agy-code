import { describe, expect, it } from "vitest";
import { extractDroppedUris, hasDraggedFiles } from "./drop";
import { filterSlashCommands, type RankableCommand } from "./slash";

function makeData(map: Record<string, string>) {
  return {
    getData(format: string): string {
      return map[format] ?? "";
    },
  };
}

describe("filterSlashCommands", () => {
  const commands: RankableCommand[] = [
    { name: "help", description: "Shortcuts and available slash commands" },
    { name: "settings", description: "Extension settings", aliases: ["config"] },
    { name: "goal", description: "Complete current goal" },
    { name: "compact", description: "Compact conversation" },
    { name: "commit", description: "Create a git commit" },
    { name: "compare", description: "Compare branches" },
    { name: "recompact", description: "Re-run compaction" },
    { name: "com", description: "Exact com command" },
    { name: "tools", description: "Tools panel", aliases: ["com"] },
    { name: "alt", description: "Alias prefix", aliases: ["combo"] },
  ];

  it("returns commands unchanged for empty or whitespace query", () => {
    expect(filterSlashCommands(commands, "")).toBe(commands);
    expect(filterSlashCommands(commands, "   ")).toBe(commands);
  });

  it("ranks exact name, exact alias, name prefix, alias prefix, substring, then description", () => {
    const names = filterSlashCommands(commands, "com").map((c) => c.name);
    expect(names).toEqual([
      "com",
      "tools",
      "compact",
      "commit",
      "compare",
      "alt",
      "recompact",
      "help",
      "goal",
    ]);
  });

  it("ranks /compact ahead of /help and /goal for /com and preserves tier order", () => {
    const subset: RankableCommand[] = [
      { name: "help", description: "Shortcuts and available slash commands" },
      { name: "goal", description: "Complete current goal" },
      { name: "compact", description: "Compact conversation" },
      { name: "commit", description: "Create a git commit" },
      { name: "compare", description: "Compare branches" },
    ];
    expect(filterSlashCommands(subset, "com").map((c) => c.name)).toEqual([
      "compact",
      "commit",
      "compare",
      "help",
      "goal",
    ]);
  });

  it("matches case-insensitively and returns empty array when nothing matches", () => {
    expect(filterSlashCommands(commands, "CON").map((c) => c.name)).toEqual([
      "settings",
      "compact",
    ]);
    expect(filterSlashCommands(commands, "zzz")).toEqual([]);
  });
});

describe("hasDraggedFiles", () => {
  it("detects standard file and VS Code explorer drag types", () => {
    expect(hasDraggedFiles({ types: ["Files"] })).toBe(true);
    expect(hasDraggedFiles({ types: ["text/uri-list"] })).toBe(true);
    expect(hasDraggedFiles({ types: ["codefiles"] })).toBe(true);
    expect(
      hasDraggedFiles({ types: ["application/vnd.code.tree.explorer"] }),
    ).toBe(true);
    expect(hasDraggedFiles({ types: [], files: [{}] })).toBe(true);
  });

  it("returns false for plain text drags and nullish transfers", () => {
    expect(hasDraggedFiles({ types: ["text/plain", "text/html"], files: [] })).toBe(
      false,
    );
    expect(hasDraggedFiles(null)).toBe(false);
    expect(hasDraggedFiles(undefined)).toBe(false);
  });
});

describe("extractDroppedUris", () => {
  it("parses text/uri-list with CRLF and comments", () => {
    const dt = makeData({
      "text/uri-list":
        "# comment line\r\nfile:///Users/alice/a.ts\r\n\r\nfile:///Users/alice/b.ts\n# another\nfile:///Users/alice/a.ts",
    });
    expect(extractDroppedUris(dt)).toEqual([
      "file:///Users/alice/a.ts",
      "file:///Users/alice/b.ts",
    ]);
  });

  it("merges codefiles JSON array and deduplicates preserving order", () => {
    const dt = makeData({
      "text/uri-list": "file:///Users/alice/a.ts",
      codefiles: JSON.stringify([
        "file:///Users/alice/a.ts",
        "/Users/alice/b.ts",
        "  ",
      ]),
    });
    expect(extractDroppedUris(dt)).toEqual([
      "file:///Users/alice/a.ts",
      "/Users/alice/b.ts",
    ]);
  });

  it("handles invalid codefiles JSON gracefully and falls back to file:// in text/plain", () => {
    expect(
      extractDroppedUris(
        makeData({
          codefiles: "{not-json",
          "text/plain": "not a uri\r\nfile:///tmp/one.md\nfile:///tmp/two.md",
        }),
      ),
    ).toEqual(["file:///tmp/one.md", "file:///tmp/two.md"]);
  });

  it("ignores non-file text/plain and handles nullish transfer", () => {
    expect(extractDroppedUris(makeData({ "text/plain": "hello world" }))).toEqual(
      [],
    );
    expect(extractDroppedUris(null)).toEqual([]);
  });
});
