export interface MaskResult {
  text: string;
  categories: string[];
  count: number;
}

const PLACEHOLDER_TOKENS = [
  "[masked:",
  "process.env",
  "import.meta",
  "os.",
  "env.",
  "***",
  "xxx",
  "example",
  "placeholder",
  "your_",
  "changeme",
];

const PEM_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const JWT_RE =
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;

const TOKEN_PREFIX_RE =
  /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-proj-[A-Za-z0-9_-]{20,}|sk-or-v1-[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{24,}|AIza[0-9A-Za-z_-]{35}|AKIA[0-9A-Z]{16}(?![0-9A-Z])|xox[baprs]-[0-9A-Za-z-]{10,}|ya29\.[0-9A-Za-z._-]{19,}[0-9A-Za-z_-])/g;

const AUTH_HEADER_RE =
  /(\bAuthorization\s*[:=]\s*["']?(?:Bearer|Basic)\s+)([^\s"',;}{]{8,})/gi;

const URL_CREDS_RE =
  /(\b(?:https?|socks5h?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|ftp):\/\/)([^:\s/@]+):([^@\s/]+)(@)/gi;

const KV_SECRET_RE =
  /(["']?[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|client[_-]?secret|session[_-]?token|cookie)["']?\s*[:=]\s*)(?:(["'])([^"'\r\n]{8,})\2|([^\s"'`,;)}\]]{8,}))/gi;

const CARD_RE = /\b[2-6]\d{3}(?:[ -]?\d{4}){3}\b/g;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/g;

const SNILS_RE = /\b\d{3}-\d{3}-\d{3}[ -]\d{2}\b/g;

const INN_RE =
  /(?<![A-Za-zА-Яа-яЁё0-9_])((?:инн|inn)\s*[:=#№]?\s*)(\d{12}|\d{10})(?!\d)/gi;

const PASSPORT_NEAR_RE =
  /(?<![A-Za-zА-Яа-яЁё0-9_])((?:паспорт|passport)[^\n\r]{0,24}?)(\b\d{2}\s?\d{2}\s+\d{6}\b)/gi;

const PASSPORT_SERIES_RE =
  /(?<![A-Za-zА-Яа-яЁё0-9_])(серия\s+)\d{2}\s?\d{2}(\s+(?:номер|№)\s*)\d{6}(?!\d)/gi;

const PHONE_RU_RE =
  /(?<![\w/.-])(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?![\dA-Za-z])/g;

const PHONE_INTL_RE =
  /(?<![\w/.-])\+[1-9]\d{0,2}[\s(-]+\d{2,4}[\s)-]+\d{3,4}[\s-]+\d{2,4}(?![\dA-Za-z])/g;

const FIO_RE =
  /(?<![A-Za-zА-Яа-яЁё0-9_])[А-ЯЁ][а-яё]{1,24}[ \t]+[А-ЯЁ][а-яё]{1,24}[ \t]+[А-ЯЁ][а-яё]{2,24}(?:ович|евич|ич|овна|евна|ична|инична)(?![A-Za-zА-Яа-яЁё0-9_])/g;

function isPlaceholder(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) {
    return true;
  }
  if (
    trimmed.startsWith("$") ||
    trimmed.startsWith("{") ||
    trimmed.startsWith("<") ||
    /\$\{[^}]+\}/.test(trimmed)
  ) {
    return true;
  }
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(trimmed)) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  return PLACEHOLDER_TOKENS.some((token) => lower.includes(token));
}

function isValidLuhn(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function maskSensitiveText(input: string): MaskResult {
  if (!input) {
    return { text: input, categories: [], count: 0 };
  }

  const found = new Set<string>();
  let count = 0;

  const mark = (category: string): string => {
    found.add(category);
    count += 1;
    return `[MASKED:${category}]`;
  };

  let text = input;

  text = text.replace(PEM_KEY_RE, () => mark("SECRET"));
  text = text.replace(JWT_RE, () => mark("SECRET"));
  text = text.replace(TOKEN_PREFIX_RE, () => mark("SECRET"));

  text = text.replace(
    AUTH_HEADER_RE,
    (match, prefix: string, secret: string) =>
      isPlaceholder(secret) ? match : `${prefix}${mark("SECRET")}`,
  );

  text = text.replace(
    URL_CREDS_RE,
    (match, scheme: string, user: string, pass: string, at: string) =>
      isPlaceholder(pass) ? match : `${scheme}${user}:${mark("SECRET")}${at}`,
  );

  text = text.replace(
    KV_SECRET_RE,
    (
      match,
      prefix: string,
      quote: string | undefined,
      quotedVal: string | undefined,
      bareVal: string | undefined,
    ) => {
      const value = quotedVal ?? bareVal ?? "";
      if (isPlaceholder(value)) {
        return match;
      }
      const token = mark("SECRET");
      return quote ? `${prefix}${quote}${token}${quote}` : `${prefix}${token}`;
    },
  );

  text = text.replace(CARD_RE, (match) => {
    const digits = match.replace(/[ -]/g, "");
    return digits.length === 16 && isValidLuhn(digits) ? mark("CARD") : match;
  });

  text = text.replace(EMAIL_RE, (match, offset: number, source: string) =>
    source[offset + match.length] === ":" ? match : mark("EMAIL"),
  );
  text = text.replace(SNILS_RE, () => mark("SNILS"));

  text = text.replace(
    INN_RE,
    (_match, prefix: string) => `${prefix}${mark("INN")}`,
  );

  text = text.replace(
    PASSPORT_NEAR_RE,
    (_match, prefix: string) => `${prefix}${mark("PASSPORT")}`,
  );

  text = text.replace(
    PASSPORT_SERIES_RE,
    (_match, prefix: string, mid: string) => {
      const token = mark("PASSPORT");
      return `${prefix}${token}${mid}${token}`;
    },
  );

  text = text.replace(PHONE_RU_RE, () => mark("PHONE"));
  text = text.replace(PHONE_INTL_RE, () => mark("PHONE"));
  text = text.replace(FIO_RE, () => mark("FIO"));

  return {
    text,
    categories: Array.from(found).sort(),
    count,
  };
}
