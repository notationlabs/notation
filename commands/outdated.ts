import { defineCommand } from "@pokit/core";
import { z } from "zod";
import {
  changedFacts,
  followedBlueprints,
  withBlueprintHistory,
} from "./_lib/blueprints";

export const command = defineCommand({
  label:
    "List the resources that follow an older version of their blueprint, or show what changed",
  context: {
    args: {
      from: "args",
      schema: z.array(z.string()).max(1).default([]),
      description:
        "Service or blueprint to show the changed facts of, such as cloudflare/r2 or cloudflare/r2/bucket",
    },
    base: {
      from: "flag",
      schema: z.string().optional(),
      description:
        "Commit to read the followed versions from, to see the changed facts after an update",
    },
  },
  run: async (_r, { context }) => {
    const [scope] = context.args;
    const outdated = followedBlueprints(context.base).filter(
      ({ id, followed, installed }) =>
        followed !== installed &&
        (!scope || id === scope || id.startsWith(`${scope}/`)),
    );
    if (!outdated.length) {
      console.log(`No resource${scope ? ` of ${scope}` : ""} is outdated.`);
      return;
    }
    const title = ({ id, followed, installed }: (typeof outdated)[number]) =>
      `${id} ${followed} -> ${installed}`;
    if (!scope) {
      for (const entry of outdated)
        console.log(`${title(entry)}\n  ${entry.files.join("\n  ")}`);
      return;
    }
    const changes = await withBlueprintHistory((repo) =>
      Promise.all(outdated.map((entry) => changedFacts(repo, entry))),
    );
    outdated.forEach((entry, index) => {
      console.log(`## ${title(entry)}\n${entry.files.join("\n")}\n`);
      console.log(
        changes[index] ??
          `The followed version has an older format, so its facts can't be compared. Check the resource against all facts: pok show ${entry.id} --facts`,
      );
      console.log("");
    });
  },
});
