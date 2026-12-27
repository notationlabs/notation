import { defineConfig } from "@pokit/core";
import { release } from "pok-plugins";
import type { ReleasePackage } from "pok-plugins";

// turbo builds the whole graph in dependency order, so every published package
// shares one build command and the plugin runs it once.
const build = "pnpm exec turbo run build";

const framework: ReleasePackage[] = [
  { file: "packages/1password/package.json", build },
  { file: "packages/aws/package.json", build },
  { file: "blood/package.json", build },
  { file: "packages/cli/package.json", build },
  { file: "packages/cloudflare/package.json", build },
  { file: "packages/core/package.json", build },
  { file: "packages/dashboard/package.json", build },
  { file: "packages/build/package.json", build },
  { file: "packages/infisical/package.json", build },
  { file: "packages/reconciler/package.json", build },
  { file: "packages/resource/package.json", build },
  { file: "packages/state/package.json", build },
  { file: "packages/std/package.json", build },
  { file: "packages/utils/package.json", build },
];

export default defineConfig({
  commandsDir: "./commands",
  appName: "notation",
  plugins: [
    release({
      // Versioning runs through changesets: `pok changeset` records changes,
      // `pok version` consumes them. Lockstep for @notation/* comes from the
      // `fixed` group in .changeset/config.json; these groups drive tagging
      // and publishing.
      changesets: true,
      packages: {
        framework: {
          label: "@notation/* framework packages",
          packages: framework,
        },
        // create-notation versions independently (0.2.x vs the framework's
        // 0.12.x), so it gets its own group, tag, and commit template.
        "create-notation": {
          label: "create-notation scaffolder",
          tag: "create-notation@%s",
          commit: "release: create-notation@%s",
          packages: [
            {
              file: "packages/create-notation/package.json",
              build: "pnpm exec turbo run build --filter=create-notation",
            },
          ],
        },
      },
    }),
  ],
});
