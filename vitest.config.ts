/// <reference types="vitest" />
import { defineConfig } from "vite";
import { reactCompiler } from "./reactCompiler.ts";

export default defineConfig({
  plugins: [reactCompiler()],
  test: {
    environment: "happy-dom",
    setupFiles: ["src/vitest.setup.ts"],
    benchmark: {
      include: ["src/**/*.bench.(js|ts)"],
    },
  },
});
