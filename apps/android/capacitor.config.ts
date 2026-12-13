import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "io.hintloop.android",
  appName: "HindSight",
  webDir: "dist/web",
  server: {
    androidScheme: "https",
  },
};

export default config;
