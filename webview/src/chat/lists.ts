export interface ListEditResult {
  value: string;
  caret: number;
}

const BULLET_RE = /^([ \t]*)([-*•])(\s+)(.*)$/;
const NUMBERED_RE = /^([ \t]*)(\d{1,3})([.)])(\s+)(.*)$/;
const LIST_LINE_RE = /^[ \t]*(?:[-*•]|\d{1,3}[.)])\s/;
const INDENT_RE = /^([ \t]*)/;

function stripCr(text: string): string {
  return text.endsWith("\r") ? text.slice(0, -1) : text;
}

function lineBounds(
  value: string,
  start: number,
  end: number,
): [number, number] {
  const lineStart = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1;
  const nextNl = value.indexOf("\n", end);
  const lineEnd = nextNl === -1 ? value.length : nextNl;
  return [lineStart, lineEnd];
}

function indentDepth(indent: string): number {
  let depth = 0;
  for (const ch of indent) {
    depth += ch === "\t" ? 2 : 1;
  }
  return depth;
}

function outdent(indent: string): string | null {
  if (indent.startsWith("\t")) {
    return indent.slice(1);
  }
  if (indent.length >= 2) {
    return indent.slice(2);
  }
  return null;
}

function hasPrevListLine(value: string, lineStart: number): boolean {
  if (lineStart <= 0) {
    return false;
  }
  const prevEnd = lineStart - 1;
  const prevStart =
    prevEnd === 0 ? 0 : value.lastIndexOf("\n", prevEnd - 1) + 1;
  return LIST_LINE_RE.test(stripCr(value.slice(prevStart, prevEnd)));
}

function nextNumberAtIndent(
  value: string,
  lineStart: number,
  targetIndent: string,
  delim: string,
): number {
  const targetDepth = indentDepth(targetIndent);
  let pos = lineStart;
  while (pos > 0) {
    const prevEnd = pos - 1;
    const prevStart =
      prevEnd === 0 ? 0 : value.lastIndexOf("\n", prevEnd - 1) + 1;
    const line = stripCr(value.slice(prevStart, prevEnd));
    if (!LIST_LINE_RE.test(line)) {
      break;
    }
    const lineIndent = line.match(INDENT_RE)![1];
    const depth = indentDepth(lineIndent);
    if (depth < targetDepth) {
      break;
    }
    if (depth === targetDepth) {
      const m = line.match(NUMBERED_RE);
      if (m && m[1] === targetIndent && m[3] === delim) {
        return Number(m[2]) + 1;
      }
      break;
    }
    pos = prevStart;
  }
  return 1;
}

function renumberFollowing(
  afterLines: string,
  indent: string,
  delim: string,
  startNum: number,
): string {
  if (!afterLines.startsWith("\n")) {
    return afterLines;
  }
  const lines = afterLines.slice(1).split("\n");
  const baseDepth = indentDepth(indent);
  let expected = startNum;

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const hasCr = raw.endsWith("\r");
    const line = hasCr ? raw.slice(0, -1) : raw;
    if (!LIST_LINE_RE.test(line)) {
      break;
    }
    const lineIndent = line.match(INDENT_RE)![1];
    const depth = indentDepth(lineIndent);
    if (depth < baseDepth) {
      break;
    }
    if (depth > baseDepth) {
      continue;
    }
    const m = line.match(NUMBERED_RE);
    if (!m || m[1] !== indent || m[3] !== delim) {
      break;
    }
    lines[i] = `${m[1]}${expected}${m[3]}${m[4]}${m[5]}${hasCr ? "\r" : ""}`;
    expected += 1;
  }

  return `\n${lines.join("\n")}`;
}

export function handleListEnter(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): ListEditResult | null {
  const [lineStart, lineEnd] = lineBounds(value, selectionStart, selectionEnd);
  const beforeCaret = stripCr(value.slice(lineStart, selectionStart));
  const afterCaret = stripCr(value.slice(selectionEnd, lineEnd));
  const collapsed = selectionStart === selectionEnd;

  const bullet = beforeCaret.match(BULLET_RE);
  if (bullet) {
    const [, indent, marker, , content] = bullet;
    if (
      collapsed &&
      content.trim() === "" &&
      afterCaret.trim() === "" &&
      hasPrevListLine(value, lineStart)
    ) {
      const nextIndent = outdent(indent);
      if (nextIndent !== null) {
        const prefix = `${nextIndent}${marker} `;
        return {
          value: value.slice(0, lineStart) + prefix + value.slice(lineEnd),
          caret: lineStart + prefix.length,
        };
      }
      return {
        value: value.slice(0, lineStart) + value.slice(lineEnd),
        caret: lineStart,
      };
    }
    const insert = `\n${indent}${marker} `;
    return {
      value: value.slice(0, selectionStart) + insert + value.slice(selectionEnd),
      caret: selectionStart + insert.length,
    };
  }

  const numbered = beforeCaret.match(NUMBERED_RE);
  if (numbered) {
    const [, indent, num, delim, , content] = numbered;
    if (
      collapsed &&
      content.trim() === "" &&
      afterCaret.trim() === "" &&
      hasPrevListLine(value, lineStart)
    ) {
      const nextIndent = outdent(indent);
      if (nextIndent !== null) {
        const nextNum = nextNumberAtIndent(value, lineStart, nextIndent, delim);
        const prefix = `${nextIndent}${nextNum}${delim} `;
        const tail = renumberFollowing(
          value.slice(lineEnd),
          nextIndent,
          delim,
          nextNum + 1,
        );
        return {
          value: value.slice(0, lineStart) + prefix + tail,
          caret: lineStart + prefix.length,
        };
      }
      return {
        value: value.slice(0, lineStart) + value.slice(lineEnd),
        caret: lineStart,
      };
    }
    const nextNum = Number(num) + 1;
    const insert = `\n${indent}${nextNum}${delim} `;
    const restOfLine = value.slice(selectionEnd, lineEnd);
    const tail = renumberFollowing(
      value.slice(lineEnd),
      indent,
      delim,
      nextNum + 1,
    );
    return {
      value: value.slice(0, selectionStart) + insert + restOfLine + tail,
      caret: selectionStart + insert.length,
    };
  }

  return null;
}

export function handleListTab(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): ListEditResult | null {
  if (selectionStart !== selectionEnd) {
    return null;
  }
  const [lineStart, lineEnd] = lineBounds(value, selectionStart, selectionEnd);
  const line = stripCr(value.slice(lineStart, lineEnd));
  if (!LIST_LINE_RE.test(line)) {
    return null;
  }
  return {
    value: `${value.slice(0, lineStart)}  ${value.slice(lineStart)}`,
    caret: selectionStart + 2,
  };
}
