import { defineConfig, devices } from "@playwright/test";

const port = 4174;
const baseURL = `http://localhost:${port}`;

// Browser tests run against the production build, so that they cover what the bundler and its plugins output.
export default defineConfig({
  testDir: "e2e",
  // This suffix keeps Vitest from picking up these files.
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    actionTimeout: 5000,
    locale: "en-US",
    serviceWorkers: "block",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `pnpm vite build --emptyOutDir && pnpm preview --port ${port} --strictPort`,
    url: baseURL,
  },
});
