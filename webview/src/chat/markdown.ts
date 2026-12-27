import { Marked, type Tokens } from "marked";

const LOCAL_IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg)$/i;
const MAYBE_LOCAL_IMAGE_RE = /\.(?:png|jpe?g|gif|webp|svg)/i;
const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const WIN_DRIVE_RE = /^[a-zA-Z]:[\\/]/;

const MAX_CACHE_ENTRIES = 500;
const MAX_CACHE_CHARS = 4_000_000;
const MAX_ENTRY_CHARS = 500_000;

interface CacheEntry<T> {
  value: T;
  weight: number;
}

class BoundedLruCache<T> {
  private readonly map = new Map<string, CacheEntry<T>>();
  private totalWeight = 0;
  hits = 0;
  misses = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxWeight: number,
    private readonly maxEntryWeight: number,
  ) {}

  get size(): number {
    return this.map.size;
  }

  get(key: string): T | undefined {
    const entry = this.map.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, weight: number): void {
    if (weight > this.maxEntryWeight) {
      return;
    }
    const existing = this.map.get(key);
    if (existing) {
      this.totalWeight -= existing.weight;
      this.map.delete(key);
    }
    while (
      this.map.size >= this.maxEntries ||
      (this.map.size > 0 && this.totalWeight + weight > this.maxWeight)
    ) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      const oldest = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldest) {
        this.totalWeight -= oldest.weight;
      }
    }
    this.map.set(key, { value, weight });
    this.totalWeight += weight;
  }

  clear(): void {
    this.map.clear();
    this.totalWeight = 0;
    this.hits = 0;
    this.misses = 0;
  }
}

export interface MarkdownImageRefs {
  readonly embedded: readonly string[];
  readonly linked: readonly string[];
}

interface CachedImageRefs extends MarkdownImageRefs {
  readonly rawLinked: readonly string[];
}

const EMPTY_HREFS: readonly string[] = Object.freeze([]);
export const EMPTY_IMAGE_REFS: MarkdownImageRefs = Object.freeze({
  embedded: EMPTY_HREFS,
  linked: EMPTY_HREFS,
});
const EMPTY_CACHED_IMAGE_REFS: CachedImageRefs = Object.freeze({
  embedded: EMPTY_HREFS,
  rawLinked: EMPTY_HREFS,
  linked: EMPTY_HREFS,
});

const renderCache = new BoundedLruCache<string>(
  MAX_CACHE_ENTRIES,
  MAX_CACHE_CHARS,
  MAX_ENTRY_CHARS,
);
const imageRefsCache = new BoundedLruCache<CachedImageRefs>(
  MAX_CACHE_ENTRIES,
  MAX_CACHE_CHARS,
  MAX_ENTRY_CHARS,
);

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeHref(raw: string): string {
  return raw.trim().replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, "");
}

function isLocalFileHref(raw: string): boolean {
  const normalized = normalizeHref(raw);
  if (!normalized || /^(https?:|mailto:|#)/i.test(normalized)) {
    return false;
  }
  return (
    /^file:/i.test(normalized) ||
    WIN_DRIVE_RE.test(normalized) ||
    !URI_SCHEME_RE.test(normalized)
  );
}

export function isLocalImageHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) {
    return false;
  }
  const clean = trimmed.split(/[?#]/, 1)[0];
  if (!clean || !LOCAL_IMAGE_EXT_RE.test(clean)) {
    return false;
  }
  return isLocalFileHref(clean);
}

function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = normalizeHref(trimmed);
  if (
    /^(https?:|mailto:|file:|#)/i.test(normalized) ||
    WIN_DRIVE_RE.test(normalized) ||
    !URI_SCHEME_RE.test(normalized)
  ) {
    return escapeHtml(trimmed);
  }
  return null;
}

function safeImageHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (/^(https?:\/\/|data:image\/(?:png|jpeg|jpg|gif|webp);base64,)/i.test(trimmed)) {
    return escapeHtml(trimmed);
  }
  return null;
}

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }: Tokens.HTML | Tokens.Tag): string {
      return escapeHtml(text);
    },
    code({ text, lang }: Tokens.Code): string {
      const label = escapeHtml((lang ?? "").trim().split(/\s+/)[0] || "text");
      const escaped = escapeHtml(text);
      return `<div class="md-code"><div class="md-code-head"><span class="md-code-lang">${label}</span><button type="button" class="md-copy-btn" data-copy-code="1">Copy</button></div><pre><code>${escaped}</code></pre></div>`;
    },
    link({ href, title, tokens }: Tokens.Link): string {
      const inner = this.parser.parseInline(tokens);
      const safe = safeHref(href);
      if (!safe) {
        return inner;
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      if (isLocalFileHref(href)) {
        return `<a href="${safe}" data-file-href="${safe}"${titleAttr}>${inner}</a>`;
      }
      return `<a href="${safe}"${titleAttr} target="_blank" rel="noopener noreferrer">${inner}</a>`;
    },
    image({ href, title, text }: Tokens.Image): string {
      const alt = escapeHtml(text);
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      const safe = safeImageHref(href);
      if (safe) {
        return `<img class="md-img" src="${safe}" alt="${alt}"${titleAttr} loading="lazy" />`;
      }
      if (isLocalImageHref(href)) {
        return `<img class="md-img is-local" data-local-src="${escapeHtml(href.trim())}" alt="${alt}"${titleAttr} loading="lazy" />`;
      }
      return alt;
    },
  },
});

function mayContainLocalImage(markdown: string): boolean {
  return MAYBE_LOCAL_IMAGE_RE.test(markdown);
}

function getCachedImageRefs(markdown: string): CachedImageRefs {
  if (!markdown || !mayContainLocalImage(markdown)) {
    return EMPTY_CACHED_IMAGE_REFS;
  }
  const cached = imageRefsCache.get(markdown);
  if (cached !== undefined) {
    return cached;
  }

  const embeddedSet = new Set<string>();
  const embedded: string[] = [];
  const rawLinked: string[] = [];
  const linkedSeen = new Set<string>();

  function walk(tokens: readonly unknown[] | undefined): void {
    if (!tokens) {
      return;
    }
    for (const raw of tokens) {
      if (!raw || typeof raw !== "object") {
        continue;
      }
      const token = raw as Record<string, unknown>;
      if (token.type === "image" && typeof token.href === "string") {
        const href = token.href.trim();
        if (isLocalImageHref(href) && !embeddedSet.has(href)) {
          embeddedSet.add(href);
          embedded.push(href);
        }
      } else if (token.type === "link" && typeof token.href === "string") {
        const href = token.href.trim();
        if (isLocalImageHref(href) && !linkedSeen.has(href)) {
          linkedSeen.add(href);
          rawLinked.push(href);
        }
      }
      if (Array.isArray(token.tokens)) {
        walk(token.tokens);
      }
      if (Array.isArray(token.items)) {
        walk(token.items);
      }
      if (Array.isArray(token.header)) {
        walk(token.header);
      }
      if (Array.isArray(token.rows)) {
        for (const row of token.rows) {
          if (Array.isArray(row)) {
            walk(row);
          }
        }
      }
    }
  }

  walk(marked.lexer(markdown));

  if (embedded.length === 0 && rawLinked.length === 0) {
    imageRefsCache.set(markdown, EMPTY_CACHED_IMAGE_REFS, markdown.length);
    return EMPTY_CACHED_IMAGE_REFS;
  }

  const frozenEmbedded = embedded.length > 0 ? Object.freeze(embedded) : EMPTY_HREFS;
  const frozenRawLinked = rawLinked.length > 0 ? Object.freeze(rawLinked) : EMPTY_HREFS;
  const filteredLinked =
    embeddedSet.size > 0
      ? rawLinked.filter((href) => !embeddedSet.has(href))
      : rawLinked;
  const frozenLinked =
    filteredLinked === rawLinked
      ? frozenRawLinked
      : filteredLinked.length > 0
        ? Object.freeze(filteredLinked)
        : EMPTY_HREFS;

  const result: CachedImageRefs = Object.freeze({
    embedded: frozenEmbedded,
    rawLinked: frozenRawLinked,
    linked: frozenLinked,
  });

  let weight = markdown.length;
  for (const href of embedded) {
    weight += href.length;
  }
  for (const href of rawLinked) {
    weight += href.length;
  }
  imageRefsCache.set(markdown, result, weight);
  return result;
}

export function extractLinkedImageHrefs(markdown: string): string[] {
  if (!markdown) {
    return [];
  }
  const refs = getCachedImageRefs(markdown);
  return refs.linked.length > 0 ? refs.linked.slice() : [];
}

export function extractMessageImageRefs(
  parts: readonly string[],
): MarkdownImageRefs {
  if (parts.length === 0) {
    return EMPTY_IMAGE_REFS;
  }
  if (parts.length === 1) {
    const single = parts[0];
    if (!single) {
      return EMPTY_IMAGE_REFS;
    }
    const refs = getCachedImageRefs(single);
    return refs.embedded.length === 0 && refs.linked.length === 0
      ? EMPTY_IMAGE_REFS
      : refs;
  }

  const partRefs: CachedImageRefs[] = [];
  for (const part of parts) {
    if (!part) {
      continue;
    }
    const refs = getCachedImageRefs(part);
    if (refs.embedded.length > 0 || refs.rawLinked.length > 0) {
      partRefs.push(refs);
    }
  }
  if (partRefs.length === 0) {
    return EMPTY_IMAGE_REFS;
  }
  if (partRefs.length === 1) {
    return partRefs[0];
  }

  const embeddedSet = new Set<string>();
  const embedded: string[] = [];
  for (const refs of partRefs) {
    for (const href of refs.embedded) {
      if (!embeddedSet.has(href)) {
        embeddedSet.add(href);
        embedded.push(href);
      }
    }
  }

  const linkedSeen = new Set<string>();
  const linked: string[] = [];
  for (const refs of partRefs) {
    for (const href of refs.rawLinked) {
      if (!embeddedSet.has(href) && !linkedSeen.has(href)) {
        linkedSeen.add(href);
        linked.push(href);
      }
    }
  }

  return {
    embedded: embedded.length > 0 ? embedded : EMPTY_HREFS,
    linked: linked.length > 0 ? linked : EMPTY_HREFS,
  };
}

export function renderMarkdown(source: string): string {
  if (!source) {
    return "";
  }
  const cached = renderCache.get(source);
  if (cached !== undefined) {
    return cached;
  }
  const html = marked.parse(source, { async: false });
  renderCache.set(source, html, source.length + html.length);
  return html;
}

export function clearMarkdownCache(): void {
  renderCache.clear();
  imageRefsCache.clear();
}

export function getMarkdownCacheStats(): {
  renderSize: number;
  renderHits: number;
  renderMisses: number;
  imageRefsSize: number;
  imageRefsHits: number;
  imageRefsMisses: number;
  maxEntries: number;
} {
  return {
    renderSize: renderCache.size,
    renderHits: renderCache.hits,
    renderMisses: renderCache.misses,
    imageRefsSize: imageRefsCache.size,
    imageRefsHits: imageRefsCache.hits,
    imageRefsMisses: imageRefsCache.misses,
    maxEntries: MAX_CACHE_ENTRIES,
  };
}
