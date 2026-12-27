import { defineConfig } from "vite";

export default defineConfig({
  build: {
    // The content policy of neod refuses inlined files.
    assetsInlineLimit: 0,
    // Most of it is the LiveKit client.
    chunkSizeWarningLimit: 800,
  },
});
