import type { Attachment } from "../../../src/types";

const MAX_TEXT_BYTES = 512 * 1024;
const FILE_DRAG_TYPES = new Set([
  "Files",
  "text/uri-list",
  "application/vnd.code.uri-list",
  "codefiles",
  "application/vnd.code.tree.explorer",
]);

export interface DragTransferLike {
  types?: ArrayLike<string> | null;
  files?: ArrayLike<unknown> | null;
}

export interface DropDataLike {
  getData(format: string): string;
}

export function hasDraggedFiles(dt: DragTransferLike | null | undefined): boolean {
  if (!dt) {
    return false;
  }
  if (dt.files && dt.files.length > 0) {
    return true;
  }
  if (dt.types) {
    for (let i = 0; i < dt.types.length; i += 1) {
      if (FILE_DRAG_TYPES.has(dt.types[i])) {
        return true;
      }
    }
  }
  return false;
}

export function shouldActivateDropOverlay(
  dt: DragTransferLike | null | undefined,
  localDragActive: boolean,
): boolean {
  return !localDragActive && hasDraggedFiles(dt);
}

export function nextDragDepthOnEnter(dragDepth: number): number {
  return Math.max(0, dragDepth) + 1;
}

export function nextDragDepthOnOver(dragDepth: number): number {
  return Math.max(dragDepth, 1);
}

export function shouldClearDropOnLeave(
  dragDepth: number,
  relatedTarget: EventTarget | null | undefined,
): boolean {
  return !relatedTarget || dragDepth <= 1;
}

export function shouldClearDropOnPointerMove(
  draggingFiles: boolean,
  buttons: number,
): boolean {
  return draggingFiles && buttons === 0;
}

export function extractDroppedUris(dt: DropDataLike | null | undefined): string[] {
  if (!dt) {
    return [];
  }
  const uris: string[] = [];
  const seen = new Set<string>();

  function push(raw: string): void {
    const value = raw.trim();
    if (!value || seen.has(value)) {
      return;
    }
    seen.add(value);
    uris.push(value);
  }

  for (const format of ["text/uri-list", "application/vnd.code.uri-list"]) {
    const uriList = dt.getData(format);
    if (!uriList) {
      continue;
    }
    for (const line of uriList.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith("#")) {
        push(trimmed);
      }
    }
  }

  const codeFiles = dt.getData("codefiles");
  if (codeFiles) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(codeFiles);
    } catch {
      parsed = null;
    }
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry === "string") {
          push(entry);
        }
      }
    }
  }

  if (uris.length === 0) {
    const plain = dt.getData("text/plain");
    if (plain) {
      for (const line of plain.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (/^file:\/\//i.test(trimmed)) {
          push(trimmed);
        }
      }
    }
  }

  return uris;
}

function readFileAsAttachment(file: File): Promise<Attachment | null> {
  return new Promise((resolve) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const reader = new FileReader();
    if (file.type.startsWith("image/")) {
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const base64 = result.includes(",") ? result.split(",")[1] : result;
        resolve({
          id,
          name: file.name || "image.png",
          mimeType: file.type,
          kind: "image",
          content: base64,
          size: file.size,
        });
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
      return;
    }
    const slice = file.size > MAX_TEXT_BYTES ? file.slice(0, MAX_TEXT_BYTES) : file;
    reader.onload = () => {
      const content = typeof reader.result === "string" ? reader.result : "";
      resolve({
        id,
        name: file.name || "file.txt",
        mimeType: file.type || "text/plain",
        kind: "file",
        content,
        size: file.size,
      });
    };
    reader.onerror = () => resolve(null);
    reader.readAsText(slice);
  });
}

export async function readFilesAsAttachments(files: File[]): Promise<Attachment[]> {
  const items = await Promise.all(files.map(readFileAsAttachment));
  return items.filter((item): item is Attachment => item !== null);
}
