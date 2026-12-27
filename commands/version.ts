import { execFileSync } from "node:child_process";
import { defineCommand } from "@pokit/core";
import { changesetsVersionCommand } from "pok-plugins";
import { releaseOptions } from "../release.config";
import { setBloodVersion } from "./_lib/blood-version";

const packages = changesetsVersionCommand(releaseOptions);

export const command = defineCommand({
  label: packages.label,
  context: packages.context,
  run: async (r, ctx) => {
    // The plugin commits and tags the npm manifests. It must not push yet, because the
    // Blood files belong to the same commit.
    await packages.run!(r, {
      ...ctx,
      context: { ...ctx.context, skipPush: true },
    });

    const tags = execFileSync("git", ["tag", "--points-at", "HEAD"], {
      cwd: r.cwd,
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    // `create-notation` has its own tag and can be released without the framework.
    const framework = tags.find((tag) => /^v\d/.test(tag));
    if (framework) {
      const files = setBloodVersion(r.cwd, framework.slice(1));
      await r.exec(`git add ${files.join(" ")}`);
      await r.exec("git commit --amend --no-edit");
      for (const tag of tags) await r.exec(`git tag --force ${tag}`);
    }

    if (!ctx.context.skipPush)
      await r.exec(`git push origin HEAD ${tags.join(" ")}`);
  },
});
