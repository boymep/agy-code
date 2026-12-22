export interface ListEditResult {
  value: string;
  caret: number;
}

const BULLET_RE = /^([ \t]*)([-*])(\s+)(.*)$/;
const NUMBERED_RE = /^([ \t]*)(\d+)\.(\s+)(.*)$/;
const LIST_LINE_RE = /^[ \t]*(?:[-*]|\d+\.)\s/;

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

export function handleListEnter(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): ListEditResult | null {
  const [lineStart, lineEnd] = lineBounds(value, selectionStart, selectionEnd);
  const beforeCaret = value.slice(lineStart, selectionStart);
  const afterCaret = value.slice(selectionEnd, lineEnd);

  const bullet = beforeCaret.match(BULLET_RE);
  if (bullet) {
    const [, indent, marker, , content] = bullet;
    if (content.trim() === "" && afterCaret.trim() === "") {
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
    const [, indent, num, , content] = numbered;
    if (content.trim() === "" && afterCaret.trim() === "") {
      return {
        value: value.slice(0, lineStart) + value.slice(lineEnd),
        caret: lineStart,
      };
    }
    const nextNum = Number(num) + 1;
    const insert = `\n${indent}${nextNum}. `;
    return {
      value: value.slice(0, selectionStart) + insert + value.slice(selectionEnd),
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
  const line = value.slice(lineStart, lineEnd);
  if (!LIST_LINE_RE.test(line)) {
    return null;
  }
  return {
    value: `${value.slice(0, lineStart)}  ${value.slice(lineStart)}`,
    caret: selectionStart + 2,
  };
}
