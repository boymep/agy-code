import path from "node:path";
import { expect, type Page } from "@playwright/test";
import type {
  HostToChatMessage,
  HostToSidebarMessage,
} from "../src/types";

export type Entry = "chat" | "sidebar";
export type Theme = "dark" | "light";

const DIST_DIR = path.resolve(__dirname, "..", "dist", "webview");

const DARK_VARS: Record<string, string> = {
  "--vscode-editor-background": "#1f1f1f",
  "--vscode-sideBar-background": "#181818",
  "--vscode-foreground": "#cccccc",
  "--vscode-focusBorder": "#0078d4",
  "--vscode-button-background": "#0078d4",
  "--vscode-button-hoverBackground": "#026ec1",
  "--vscode-button-foreground": "#ffffff",
  "--vscode-input-background": "#3c3c3c",
  "--vscode-menu-background": "#252526",
  "--vscode-editorWidget-background": "#252526",
  "--vscode-errorForeground": "#f14c4c",
  "--vscode-textLink-foreground": "#3794ff",
  "--vscode-testing-iconPassed": "#73c991",
  "--vscode-charts-yellow": "#cca700",
  "--vscode-scrollbarSlider-background": "rgba(121, 121, 121, 0.4)",
  "--vscode-scrollbarSlider-hoverBackground": "rgba(100, 100, 100, 0.7)",
  "--vscode-font-family":
    '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  "--vscode-editor-font-family":
    "ui-monospace, SFMono-Regular, Menlo, monospace",
};

const LIGHT_VARS: Record<string, string> = {
  "--vscode-editor-background": "#ffffff",
  "--vscode-sideBar-background": "#f3f3f3",
  "--vscode-foreground": "#3b3b3b",
  "--vscode-focusBorder": "#005fb8",
  "--vscode-button-background": "#005fb8",
  "--vscode-button-hoverBackground": "#0258a8",
  "--vscode-button-foreground": "#ffffff",
  "--vscode-input-background": "#ffffff",
  "--vscode-menu-background": "#ffffff",
  "--vscode-editorWidget-background": "#f3f3f3",
  "--vscode-errorForeground": "#e51400",
  "--vscode-textLink-foreground": "#006ab1",
  "--vscode-testing-iconPassed": "#388a34",
  "--vscode-charts-yellow": "#bf8803",
  "--vscode-scrollbarSlider-background": "rgba(100, 100, 100, 0.4)",
  "--vscode-scrollbarSlider-hoverBackground": "rgba(100, 100, 100, 0.7)",
  "--vscode-font-family":
    '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  "--vscode-editor-font-family":
    "ui-monospace, SFMono-Regular, Menlo, monospace",
};

interface HarnessWindow extends Window {
  __posted: unknown[];
  __vscodeState: unknown;
  acquireVsCodeApi: () => {
    postMessage: (msg: unknown) => void;
    getState: () => unknown;
    setState: (state: unknown) => void;
  };
}

function buildHtml(theme: Theme): string {
  const vars = theme === "dark" ? DARK_VARS : LIGHT_VARS;
  const css = Object.entries(vars)
    .map(([k, v]) => `${k}: ${v};`)
    .join("\n");
  const cls = theme === "dark" ? "vscode-dark" : "vscode-light";
  return `<!DOCTYPE html>
<html lang="en" class="${cls}" style="color-scheme: ${theme};">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>:root { ${css} }</style>
  <script>
    window.__posted = [];
    window.__vscodeState = undefined;
    window.acquireVsCodeApi = function () {
      return {
        postMessage(msg) {
          const cloned = structuredClone(msg);
          window.__posted.push(cloned);
          window.dispatchEvent(new CustomEvent("agy:posted", { detail: cloned }));
        },
        getState() {
          return window.__vscodeState;
        },
        setState(state) {
          window.__vscodeState = structuredClone(state);
        },
      };
    };
  </script>
</head>
<body class="${cls}">
  <div id="app"></div>
</body>
</html>`;
}

export async function mountWebview(
  page: Page,
  entry: Entry,
  theme: Theme = "dark"
): Promise<void> {
  await page.setContent(buildHtml(theme), { waitUntil: "domcontentloaded" });
  await page.addStyleTag({ path: path.join(DIST_DIR, `${entry}.css`) });
  await page.addScriptTag({ path: path.join(DIST_DIR, `${entry}.js`) });
  await page.waitForFunction(() => {
    const w = window as unknown as Partial<HarnessWindow>;
    return (
      Array.isArray(w.__posted) &&
      w.__posted.some(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          (m as { type?: string }).type === "ready"
      )
    );
  });
}

export async function sendHostMessage(
  page: Page,
  msg: HostToChatMessage | HostToSidebarMessage
): Promise<void> {
  await page.evaluate((payload) => {
    window.dispatchEvent(new MessageEvent("message", { data: payload }));
  }, msg);
}

export async function getPosted<T = Record<string, unknown>>(
  page: Page
): Promise<T[]> {
  return page.evaluate(
    () => (window as unknown as HarnessWindow).__posted
  ) as Promise<T[]>;
}

export async function clearPosted(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as HarnessWindow).__posted = [];
  });
}

export interface ErrorGuard {
  consoleErrors: string[];
  pageErrors: string[];
  assertClean: () => void;
}

export function attachErrorGuards(page: Page): ErrorGuard {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  return {
    consoleErrors,
    pageErrors,
    assertClean() {
      expect(consoleErrors, "console errors").toEqual([]);
      expect(pageErrors, "page errors").toEqual([]);
    },
  };
}
