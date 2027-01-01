import { defineConfig } from "@pokit/core";
import { release, update } from "pok-plugins";
import { releaseOptions } from "./release.config";

export default defineConfig({
  commandsDir: "./commands",
  appName: "notation",
  // `commands/version.ts` replaces the plugin's `version` command.
  plugins: [
    release(releaseOptions),
    update({
      check: "pnpm exec pok typecheck",
      generate: [
        {
          // The Blood coordinator contains Durable's code. The generator reads
          // built packages.
          dependency: "@notation/durable",
          commands: [
            "pnpm --filter @notation/cloudflare^... build",
            "pnpm --filter @notation/cloudflare generate:coordinator",
          ],
        },
      ],
    }),
  ],
});
