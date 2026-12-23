// Runs the browser suite with both relays behind a proxy that negotiates
// permessage-deflate with the browser, as many public relays do.
import { defineConfig } from "@playwright/test";
import base from "./playwright.config.mjs";

const relay = (port, upstream) => [
  {
    command: `${process.env.PURITY_NAK ?? "nak"} serve --hostname 127.0.0.1 --port ${upstream} < /dev/null`,
    port: upstream,
    reuseExistingServer: false,
  },
  {
    command: `node tests/helpers/deflate-relay-proxy.mjs ${port} ws://127.0.0.1:${upstream}/ws`,
    port,
    reuseExistingServer: false,
  },
];

export default defineConfig({
  ...base,
  webServer: [base.webServer[0], ...relay(18877, 18887), ...relay(18878, 18888)],
});
