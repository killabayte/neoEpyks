import { defineConfig } from "@playwright/test";

// Own ports, so the tests run next to `make dev`.
export const site = "http://localhost:18080";
export const keys = { LIVEKIT_API_KEY: "e2e", LIVEKIT_API_SECRET: "only-for-tests-on-this-computer-0123456789" };

/** The environment of neod. What it sends to a push service ends at a port where nobody listens. */
export const environment = { ...keys, HTTPS_PROXY: "http://127.0.0.1:9" };

/** A new household for every run. */
export const db = "../.bin/e2e/neoepyks.db";

export const documentTitle = "Letter to the building association";

/** The STUN server that LiveKit on this port names to the pages. Nobody answers there, see dev/livekit.yaml. */
export const stun = (port: number) => `127.0.0.1:${port}`;

/** The environment of a LiveKit server on this port. Its media go through the second port after it. */
export const livekit = (port: number) => ({
  LIVEKIT_CONFIG: `port: ${port}
bind_addresses: [127.0.0.1]
rtc:
  udp_port: ${port + 2}
  tcp_port: 0
  ips: { includes: [127.0.0.0/8] }
  node_ip: 127.0.0.1
  enable_loopback_candidate: true
  stun_servers: ["${stun(port)}"]
logging: { level: warn }
`,
  LIVEKIT_KEYS: `${keys.LIVEKIT_API_KEY}: ${keys.LIVEKIT_API_SECRET}`,
});

// Chrome's fake microphone beeps, so a test can measure what the other side receives.
// The beeps do not go to the real speakers.
// Chrome's picker cannot be operated by a test, so it chooses the tab with the document by itself.
export const args = [
  "--use-fake-device-for-media-stream",
  "--mute-audio",
  `--auto-select-tab-capture-source-by-title=${documentTitle}`,
];

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  timeout: 40_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: site,
    channel: "chrome",
    locale: "en-US",
    launchOptions: { args },
  },
  webServer: [
    {
      command: "../.bin/livekit-server",
      env: livekit(17880),
      url: "http://127.0.0.1:17880",
    },
    {
      command: `rm -rf ../.bin/e2e && mkdir ../.bin/e2e && ` +
        `exec ../.bin/neod serve -db ${db} -listen 127.0.0.1:18080 -livekit http://127.0.0.1:17880`,
      env: environment,
      url: site,
    },
  ],
});
