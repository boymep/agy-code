import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, defineConfig } from "@playwright/test";

function resolveBrowser(): {
  channel?: string;
  launchOptions?: { executablePath: string };
} {
  try {
    if (fs.existsSync(chromium.executablePath())) {
      return {};
    }
  } catch {}

  const cacheDir = path.join(os.homedir(), "Library", "Caches", "ms-playwright");
  if (fs.existsSync(cacheDir)) {
    const dirs = fs
      .readdirSync(cacheDir)
      .filter((name) => name.startsWith("chromium-"))
      .sort()
      .reverse();
    const candidates = [
      path.join(
        "chrome-mac-arm64",
        "Google Chrome for Testing.app",
        "Contents",
        "MacOS",
        "Google Chrome for Testing"
      ),
      path.join("chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
    ];
    for (const dir of dirs) {
      for (const rel of candidates) {
        const executablePath = path.join(cacheDir, dir, rel);
        if (fs.existsSync(executablePath)) {
          return { launchOptions: { executablePath } };
        }
      }
    }
  }

  return { channel: "chrome" };
}

export default defineConfig({
  testDir: "./e2e",
  timeout: 20_000,
  fullyParallel: true,
  reporter: "line",
  use: {
    browserName: "chromium",
    headless: true,
    ...resolveBrowser(),
  },
});
