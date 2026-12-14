import { Marked, type Tokens } from "marked";

const LOCAL_IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg)$/i;
const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const WIN_DRIVE_RE = /^[a-zA-Z]:[\\/]/;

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

export function extractLinkedImageHrefs(markdown: string): string[] {
  if (!markdown) {
    return [];
  }
  const embedded = new Set<string>();
  const linked: string[] = [];
  const seen = new Set<string>();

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
        embedded.add(token.href.trim());
      } else if (token.type === "link" && typeof token.href === "string") {
        const href = token.href.trim();
        if (isLocalImageHref(href) && !seen.has(href)) {
          seen.add(href);
          linked.push(href);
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
  return linked.filter((href) => !embedded.has(href));
}

export function renderMarkdown(source: string): string {
  if (!source) {
    return "";
  }
  return marked.parse(source, { async: false });
}
