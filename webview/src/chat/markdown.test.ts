import { afterEach, describe, expect, it, vi } from "vitest";
import { Marked } from "marked";
import {
  clearMarkdownCache,
  EMPTY_IMAGE_REFS,
  extractLinkedImageHrefs,
  extractMessageImageRefs,
  getMarkdownCacheStats,
  isLocalImageHref,
  renderMarkdown,
} from "./markdown";

afterEach(() => {
  clearMarkdownCache();
  vi.restoreAllMocks();
});

describe("isLocalImageHref", () => {
  it("recognizes local image paths and rejects remote or non-image hrefs", () => {
    expect(isLocalImageHref("./shot.png")).toBe(true);
    expect(isLocalImageHref("assets/photo.JPEG?v=2#top")).toBe(true);
    expect(isLocalImageHref("file:///tmp/diagram.svg")).toBe(true);
    expect(isLocalImageHref("C:\\Users\\alice\\pic.webp")).toBe(true);
    expect(isLocalImageHref("https://example.com/a.png")).toBe(false);
    expect(isLocalImageHref("data:image/png;base64,AAAA")).toBe(false);
    expect(isLocalImageHref("mailto:test@example.com")).toBe(false);
    expect(isLocalImageHref("#section.png")).toBe(false);
    expect(isLocalImageHref("./readme.md")).toBe(false);
    expect(isLocalImageHref("   ")).toBe(false);
  });
});

describe("renderMarkdown", () => {
  it("renders markdown features, local images, file links, and escapes raw html", () => {
    expect(renderMarkdown("")).toBe("");

    const md = [
      "Hello **world** <script>alert(1)</script>",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "[local file](./src/index.ts) and [ext](https://example.com)",
      "![local](./shot.png) ![remote](https://example.com/pic.png)",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).toContain("<strong>world</strong>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('data-copy-code="1"');
    expect(html).toContain('data-file-href="./src/index.ts"');
    expect(html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('class="md-img is-local" data-local-src="./shot.png"');
    expect(html).toContain('class="md-img" src="https://example.com/pic.png"');
  });

  it("caches rendered HTML and skips re-parsing identical input", () => {
    const md = "## Cached heading\n\nSome paragraph text.";

    const first = renderMarkdown(md);
    const second = renderMarkdown(md);

    expect(second).toBe(first);
    const stats = getMarkdownCacheStats();
    expect(stats.renderSize).toBe(1);
    expect(stats.renderHits).toBe(1);
    expect(stats.renderMisses).toBe(1);
  });

  it("evicts least-recently-used entries when exceeding max cache capacity", () => {
    const { maxEntries } = getMarkdownCacheStats();

    for (let i = 0; i < maxEntries; i++) {
      renderMarkdown(`entry-${i}`);
    }
    expect(getMarkdownCacheStats()).toMatchObject({
      renderSize: maxEntries,
      renderHits: 0,
      renderMisses: maxEntries,
    });

    // Refresh entry-0 so entry-1 becomes the oldest entry.
    renderMarkdown("entry-0");
    expect(getMarkdownCacheStats()).toMatchObject({
      renderHits: 1,
      renderMisses: maxEntries,
    });

    // Inserting one more entry must evict entry-1, keeping entry-0 cached.
    renderMarkdown("entry-overflow");
    expect(getMarkdownCacheStats()).toMatchObject({
      renderSize: maxEntries,
      renderHits: 1,
      renderMisses: maxEntries + 1,
    });

    renderMarkdown("entry-0");
    expect(getMarkdownCacheStats()).toMatchObject({
      renderHits: 2,
      renderMisses: maxEntries + 1,
    });

    renderMarkdown("entry-1");
    expect(getMarkdownCacheStats()).toMatchObject({
      renderHits: 2,
      renderMisses: maxEntries + 2,
    });
  });

  it("does not cache oversized entries or evict existing entries for them", () => {
    renderMarkdown("keep-me");
    expect(getMarkdownCacheStats().renderSize).toBe(1);

    const huge = "a".repeat(300_000);
    const html = renderMarkdown(huge);
    expect(html).toContain("aaaa");
    expect(getMarkdownCacheStats().renderSize).toBe(1);

    const before = getMarkdownCacheStats();
    renderMarkdown("keep-me");
    const after = getMarkdownCacheStats();
    expect(after.renderHits).toBe(before.renderHits + 1);
    expect(after.renderMisses).toBe(before.renderMisses);
  });
});

describe("extractLinkedImageHrefs", () => {
  it("fast-paths plain markdown without invoking marked.lexer", () => {
    const lexerSpy = vi.spyOn(Marked.prototype, "lexer");

    expect(extractLinkedImageHrefs("")).toEqual([]);
    expect(extractLinkedImageHrefs("Just plain text with `code` and [doc](./a.md)")).toEqual([]);
    expect(lexerSpy).not.toHaveBeenCalled();
    expect(getMarkdownCacheStats().imageRefsSize).toBe(0);
  });

  it("extracts linked local images, excludes embedded ones, and handles nested/reference forms", () => {
    const md = [
      "![inline](./embedded.png)",
      "[duplicate](./embedded.png)",
      "- [first](./one.png)",
      "> [second](C:\\shots\\two.jpg?v=1)",
      "| col |",
      "| --- |",
      "| [third](./three.webp) |",
      "[remote](https://example.com/four.png)",
      "[dup-first](./one.png)",
      "[ref-link][imgref]",
      "",
      "[imgref]: ./ref.svg",
    ].join("\n");

    expect(extractLinkedImageHrefs(md)).toEqual([
      "./one.png",
      "C:\\shots\\two.jpg?v=1",
      "./three.webp",
      "./ref.svg",
    ]);
  });

  it("caches results, prevents caller mutation of cache, and bounds cache size", () => {
    const lexerSpy = vi.spyOn(Marked.prototype, "lexer");
    const md = "See [shot](./cached.png) for details.";

    const first = extractLinkedImageHrefs(md);
    expect(first).toEqual(["./cached.png"]);
    first.push("./mutated.png");

    const second = extractLinkedImageHrefs(md);
    expect(second).toEqual(["./cached.png"]);
    expect(lexerSpy).toHaveBeenCalledTimes(1);

    const { maxEntries } = getMarkdownCacheStats();
    for (let i = 0; i < maxEntries + 20; i++) {
      extractLinkedImageHrefs(`Check [img-${i}](./img-${i}.png)`);
    }
    expect(getMarkdownCacheStats().imageRefsSize).toBe(maxEntries);
  });
});

describe("extractMessageImageRefs", () => {
  it("returns stable EMPTY_IMAGE_REFS singleton for text-only parts", () => {
    expect(extractMessageImageRefs([])).toBe(EMPTY_IMAGE_REFS);
    expect(extractMessageImageRefs(["hello", "world"])).toBe(EMPTY_IMAGE_REFS);
  });

  it("deduplicates across parts and reuses cached finished parts while streaming", () => {
    const lexerSpy = vi.spyOn(Marked.prototype, "lexer");
    const part0 = "Finished part with ![shot](./a.png) and [link](./b.png)";
    const part1Chunk1 = "Streaming [same](./a.png) and [extra](./c.png)";
    const part1Chunk2 = "Streaming [same](./a.png) and [extra](./c.png) more text";

    const first = extractMessageImageRefs([part0, part1Chunk1]);
    expect(first.embedded).toEqual(["./a.png"]);
    expect(first.linked).toEqual(["./b.png", "./c.png"]);
    expect(lexerSpy).toHaveBeenCalledTimes(2);

    const second = extractMessageImageRefs([part0, part1Chunk2]);
    expect(second.embedded).toEqual(["./a.png"]);
    expect(second.linked).toEqual(["./b.png", "./c.png"]);
    // Only the mutated streaming part was lexed; part0 hit the cache.
    expect(lexerSpy).toHaveBeenCalledTimes(3);
  });
});
