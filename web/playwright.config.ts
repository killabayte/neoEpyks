import { defineConfig } from "@playwright/test";

// Own ports, so the tests run next to `make dev`.
export const site = "http://localhost:18080";
export const keys = { LIVEKIT_API_KEY: "e2e", LIVEKIT_API_SECRET: "only-for-tests-on-this-computer-0123456789" };

/** A new household for every run. */
export const db = "../.bin/e2e/neoepyks.db";

export const documentTitle = "Letter to the building association";

const livekit = `port: 17880
bind_addresses: [127.0.0.1]
rtc: { udp_port: 17882, tcp_port: 0, ips: { includes: [127.0.0.0/8] }, node_ip: 127.0.0.1, enable_loopback_candidate: true }
logging: { level: warn }
`;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  timeout: 40_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: site,
    channel: "chrome",
    locale: "en-US",
    // Chrome's fake microphone beeps, so a test can measure what the other side receives.
    // The beeps do not go to the real speakers.
    // Chrome's picker cannot be operated by a test, so it chooses the tab with the document by itself.
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--mute-audio",
        `--auto-select-tab-capture-source-by-title=${documentTitle}`,
      ],
    },
  },
  webServer: [
    {
      command: "../.bin/livekit-server",
      env: { LIVEKIT_CONFIG: livekit, LIVEKIT_KEYS: `${keys.LIVEKIT_API_KEY}: ${keys.LIVEKIT_API_SECRET}` },
      url: "http://127.0.0.1:17880",
    },
    {
      command: `rm -rf ../.bin/e2e && mkdir ../.bin/e2e && ` +
        `exec ../.bin/neod serve -db ${db} -listen 127.0.0.1:18080 -livekit http://127.0.0.1:17880`,
      env: keys,
      url: site,
    },
  ],
});
