import { resolve } from "path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import handlebars from "vite-plugin-handlebars";
import { VitePWA } from "vite-plugin-pwa";
import { reactCompiler } from "./reactCompiler.ts";

const dirname = import.meta.dirname;
const root = resolve(dirname, "src", "pages");
const outDir = resolve(dirname, "dist");

// Default values of these hosts are only for development, so that production builds never refer to localhost.
function getApiHost(command: string, mode: string): string {
  if (process.env.API_HOST) return process.env.API_HOST;
  if (mode === "development") return "http://localhost:8787/";
  // Preview deployments of Cloudflare Pages may not have it. "main" is the production branch.
  // "example.invalid" never resolves, so that features depending on the API clearly fail there.
  const pagesBranch = process.env.CF_PAGES_BRANCH;
  if (pagesBranch && pagesBranch !== "main") {
    console.warn("API_HOST isn't set. Features depending on the API don't work in this preview.");
    return "https://example.invalid/";
  }
  // Without this, requests would go to the app itself and some of them could look successful.
  if (command === "build") throw new Error("API_HOST is required to build the app. e.g. http://localhost:8787/");
  return "";
}

// Shown in the privacy policy as the date of the change for the remote MCP. Set the actual date when it's released.
const REMOTE_MCP_RELEASE_DATE = "Not released yet";

// The remote MCP feature is hidden when this is empty.
function getRemoteMcpHost(mode: string): string {
  return process.env.REMOTE_MCP_HOST ?? (mode === "development" ? "http://localhost:8788/" : "");
}

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => ({
  root,
  build: {
    outDir,
    rollupOptions: {
      input: {
        index: resolve(dirname, "src", "pages", "index.html"),
        "auth-result": resolve(dirname, "src", "pages", "auth-result", "index.html"),
        "connect-ai": resolve(dirname, "src", "pages", "connect-ai", "index.html"),
        "privacy-policy": resolve(dirname, "src", "pages", "terms", "privacy-policy", "index.html"),
      },
    },
  },
  resolve: {
    alias:
      mode === "production"
        ? {
            "y-indexeddb": resolve(dirname, "src", "stubs", "y-indexeddb.ts"),
          }
        : undefined,
  },
  publicDir: resolve(dirname, "public"),
  plugins: [
    react(),
    reactCompiler(),
    handlebars({
      partialDirectory: resolve(dirname, "src", "partials"),
      context: {
        title: "No-man's folly",
        remoteMcp: !!getRemoteMcpHost(mode),
        remoteMcpReleaseDate: REMOTE_MCP_RELEASE_DATE,
      },
    }),
    VitePWA({
      workbox: {
        globPatterns: ["**/*"],
      },
      includeAssets: ["**/*"],
      manifest: {
        theme_color: "#bfbfbf",
        background_color: "#bfbfbf",
        display: "standalone",
        orientation: "landscape",
        scope: "/",
        start_url: "/",
        name: "No-man's folly",
        short_name: "No-man's folly",
        icons: [
          {
            src: "/icon-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/icon-256x256.png",
            sizes: "256x256",
            type: "image/png",
          },
          {
            src: "/icon-384x384.png",
            sizes: "384x384",
            type: "image/png",
          },
          {
            src: "/icon-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
        ],
      },
    }),
  ],
  define: {
    "process.env.APP_VERSION": JSON.stringify(process.env.npm_package_version),
    "process.env.CONTACT_FORM_URL": JSON.stringify(process.env.CONTACT_FORM_URL ?? "example.com"),
    "process.env.BUYMEACOFFEE_URL": JSON.stringify(process.env.BUYMEACOFFEE_URL ?? "example.com"),
    "process.env.ASSETS_PATH": JSON.stringify(process.env.ASSETS_PATH ?? "https://assets.no-mans-folly.com/"),
    "process.env.DOC_PATH": JSON.stringify(process.env.DOC_PATH ?? "https://doc.no-mans-folly.com/"),
    "process.env.API_HOST": JSON.stringify(getApiHost(command, mode)),
    "process.env.REMOTE_MCP_HOST": JSON.stringify(getRemoteMcpHost(mode)),
    // Dev project: https://console.cloud.google.com/apis/dashboard?project=test-no-mans-folly
    "process.env.GOOGLE_CLIENT_ID": JSON.stringify(
      process.env.GOOGLE_CLIENT_ID ?? "523071152184-qoep1r9m6erdtr75tc31faorivohrpok.apps.googleusercontent.com",
    ),
    "process.env.GOOGLE_API_KEY": JSON.stringify(
      process.env.GOOGLE_API_KEY ?? "AIzaSyAAl4rKH1gNhAFcmW_KUqw2oGcgZgfAi34",
    ),
  },
}));
