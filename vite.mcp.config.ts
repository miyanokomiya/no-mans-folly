import { readFileSync } from "fs";
import { resolve } from "path";
import { defineConfig, type Plugin } from "vite";

const dirname = import.meta.dirname;
const packageDir = resolve(dirname, "src", "mcp", "package");

// Makes the output directory ready to be published as an npm package.
function emitPackageFiles(): Plugin {
  return {
    name: "emit-package-files",
    generateBundle() {
      const files = {
        "package.json": resolve(packageDir, "package.json"),
        "README.md": resolve(packageDir, "README.md"),
        LICENSE: resolve(dirname, "COPYING"),
      };
      Object.entries(files).forEach(([fileName, path]) => {
        this.emitFile({ type: "asset", fileName, source: readFileSync(path) });
      });
    },
  };
}

// Bundles the local MCP server into a single file that depends only on Node.js.
export default defineConfig({
  publicDir: false,
  plugins: [emitPackageFiles()],
  build: {
    ssr: resolve(dirname, "src", "mcp", "main.ts"),
    outDir: resolve(dirname, "dist-mcp"),
    target: "node22",
    license: { fileName: "THIRD_PARTY_LICENSES.md" },
    rollupOptions: {
      output: { entryFileNames: "server.mjs", banner: "#!/usr/bin/env node" },
    },
  },
  ssr: { noExternal: true },
});
