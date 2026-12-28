import { defineConfig } from "@pokit/core";
import { release } from "pok-plugins";
import { releaseOptions } from "./release.config";

export default defineConfig({
  commandsDir: "./commands",
  appName: "notation",
  // `commands/version.ts` replaces the plugin's `version` command.
  plugins: [release(releaseOptions)],
});
