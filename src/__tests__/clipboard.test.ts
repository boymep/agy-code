import { describe, expect, it } from "vitest";
import {
  MAX_CLIPBOARD_PNG_BYTES,
  buildImageClipboardCommand,
  decodePngDataUrl,
} from "../clipboard";

describe("buildImageClipboardCommand", () => {
  it("builds PowerShell STA command with image disposal on win32", () => {
    const filePath = "C:\\Temp\\agy-clip-1.png";
    const spec = buildImageClipboardCommand(filePath, "win32", {
      PATH: "C:\\Windows\\System32",
    });

    expect(spec.command).toBe("powershell.exe");
    expect(spec.args).toContain("-STA");
    expect(spec.args).toContain("-NoProfile");
    expect(spec.args).toContain("-NonInteractive");
    expect(spec.args.join(" ")).toContain("$env:AGY_CLIP_PATH");
    expect(spec.args.join(" ")).toContain("$img.Dispose()");
    expect(spec.env.AGY_CLIP_PATH).toBe(filePath);
    expect(spec.useStdin).toBeUndefined();
  });

  it("builds osascript PNGf command on darwin", () => {
    const filePath = "/tmp/agy-clip-2.png";
    const spec = buildImageClipboardCommand(filePath, "darwin", {
      PATH: "/usr/bin",
    });

    expect(spec.command).toBe("osascript");
    expect(spec.args[0]).toBe("-e");
    expect(spec.args[1]).toContain("PNGf");
    expect(spec.args[1]).toContain("AGY_CLIP_PATH");
    expect(spec.env.AGY_CLIP_PATH).toBe(filePath);
    expect(spec.useStdin).toBeUndefined();
  });

  it("uses wl-copy on Wayland and xclip on X11 on linux", () => {
    const filePath = "/tmp/agy-clip-3.png";

    const wayland = buildImageClipboardCommand(filePath, "linux", {
      WAYLAND_DISPLAY: "wayland-0",
    });
    expect(wayland.command).toBe("wl-copy");
    expect(wayland.args).toEqual(["--type", "image/png"]);
    expect(wayland.useStdin).toBe(true);

    const x11 = buildImageClipboardCommand(filePath, "linux", {
      DISPLAY: ":0",
    });
    expect(x11.command).toBe("xclip");
    expect(x11.args).toEqual([
      "-selection",
      "clipboard",
      "-t",
      "image/png",
      "-i",
      filePath,
    ]);
    expect(x11.useStdin).toBeUndefined();
  });
});

describe("decodePngDataUrl", () => {
  it("decodes valid PNG data URLs", () => {
    const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const url = `data:image/png;base64,${payload.toString("base64")}`;

    const decoded = decodePngDataUrl(url);
    expect(decoded).toEqual(payload);
  });

  it("rejects non-PNG, empty, and malformed data URLs", () => {
    expect(decodePngDataUrl("data:image/jpeg;base64,AAAA")).toBeNull();
    expect(decodePngDataUrl("data:image/webp;base64,AAAA")).toBeNull();
    expect(decodePngDataUrl("data:image/png;base64,")).toBeNull();
    expect(decodePngDataUrl("data:image/png;base64,!!!invalid!!!")).toBeNull();
    expect(decodePngDataUrl("https://example.com/a.png")).toBeNull();
  });

  it("rejects PNG payloads exceeding 15 MB", () => {
    const oversized = Buffer.alloc(MAX_CLIPBOARD_PNG_BYTES + 1, 1);
    const url = `data:image/png;base64,${oversized.toString("base64")}`;
    expect(decodePngDataUrl(url)).toBeNull();
  });
});
