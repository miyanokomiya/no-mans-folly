import { resolve } from "path";
import { defineConfig } from "vite";

const dirname = import.meta.dirname;

// Bundles the local MCP server into a single file that depends only on Node.js.
export default defineConfig({
  publicDir: false,
  build: {
    ssr: resolve(dirname, "src", "mcp", "main.ts"),
    outDir: resolve(dirname, "dist-mcp"),
    target: "node22",
    rollupOptions: {
      output: { entryFileNames: "server.mjs" },
    },
  },
  ssr: { noExternal: true },
});
