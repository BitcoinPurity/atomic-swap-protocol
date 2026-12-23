import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/browser",
  workers: 1,
  timeout: 30000,
  use: {
    baseURL: "http://127.0.0.1:18080",
    headless: true,
    launchOptions: process.env.PURITY_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PURITY_CHROMIUM_EXECUTABLE }
      : {},
  },
  webServer: [
    {
      command: "python3 tools/browser_static_server.py 18080 --directory web",
      url: "http://127.0.0.1:18080",
      reuseExistingServer: false,
    },
    ...[18877, 18878].map(port => ({
      command: `${process.env.PURITY_NAK ?? "nak"} serve --hostname 127.0.0.1 --port ${port} < /dev/null`,
      port,
      reuseExistingServer: false,
    })),
  ],
});
