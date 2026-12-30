import { build } from "vite";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const isWatch = process.argv.includes("--watch");

async function run() {
  // 1. Build React HTML pages (popup + welcome) + copy public/ (manifest + icons)
  await build({
    configFile: resolve(__dirname, "vite.config.ts"),
    build: {
      watch: isWatch ? {} : null,
    },
  });

  // 2. Build MV3 service worker as single ES module
  await build({
    configFile: false,
    publicDir: false,
    build: {
      outDir: resolve(__dirname, "dist"),
      emptyOutDir: false,
      sourcemap: false,
      watch: isWatch ? {} : null,
      lib: {
        entry: resolve(__dirname, "src/background/index.ts"),
        name: "SnatchBackground",
        formats: ["es"],
        fileName: () => "background.js",
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 3. Build content script as self-contained IIFE (MV3 content scripts cannot use bare chunk imports)
  await build({
    configFile: false,
    publicDir: false,
    build: {
      outDir: resolve(__dirname, "dist"),
      emptyOutDir: false,
      sourcemap: false,
      watch: isWatch ? {} : null,
      lib: {
        entry: resolve(__dirname, "src/content/index.ts"),
        name: "SnatchContent",
        formats: ["iife"],
        fileName: () => "content.js",
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  console.log("Snatch extension build complete -> extension/dist");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
