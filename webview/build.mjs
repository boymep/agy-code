import { rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(root, "../dist/webview");

rmSync(outDir, { recursive: true, force: true });

for (const name of ["chat", "sidebar"]) {
  await build({
    root,
    build: {
      outDir,
      emptyOutDir: false,
      cssCodeSplit: false,
      rollupOptions: {
        input: resolve(root, "src", name, "main.ts"),
        output: {
          format: "iife",
          name: `agy_${name}`,
          inlineDynamicImports: true,
          entryFileNames: `${name}.js`,
          assetFileNames: (asset) => {
            const isCss =
              asset.names?.some((n) => n.endsWith(".css")) ||
              asset.name?.endsWith(".css");
            return isCss ? `${name}.css` : "[name][extname]";
          },
        },
      },
    },
  });
}
