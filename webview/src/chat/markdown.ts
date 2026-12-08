import { Marked, type Tokens } from "marked";

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = trimmed.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, "");
  if (
    /^(https?:|mailto:|#)/i.test(normalized) ||
    !/^[a-z][a-z0-9+.-]*:/i.test(normalized)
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
      return `<a href="${safe}"${titleAttr} target="_blank" rel="noopener noreferrer">${inner}</a>`;
    },
    image({ href, title, text }: Tokens.Image): string {
      const safe = safeImageHref(href);
      if (!safe) {
        return escapeHtml(text);
      }
      const alt = escapeHtml(text);
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `<img src="${safe}" alt="${alt}"${titleAttr} />`;
    },
  },
});

export function renderMarkdown(source: string): string {
  if (!source) {
    return "";
  }
  return marked.parse(source, { async: false });
}
