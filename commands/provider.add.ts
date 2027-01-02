import { defineCommand } from "@pokit/core";
import { z } from "zod";
import { addProvider } from "./_lib/providers";

export const command = defineCommand({
  label:
    "Add a provider package, or the clients of new services to an existing one",
  context: {
    args: {
      from: "args",
      schema: z.array(z.string()).default([]),
      description:
        "The provider's ID, such as github for @notation/blueprints-github",
    },
    blueprints: {
      from: "flag",
      schema: z.string().optional(),
      description:
        "Version or file: path of the Blueprints package, by default the latest version on npm",
    },
  },
  run: async (_r, { context }) => {
    const [id, ...rest] = context.args;
    if (!id || rest.length || !/^[a-z0-9-]+$/.test(id)) {
      throw new Error("Expected the ID of one provider, such as github.");
    }
    const written = await addProvider(id, context.blueprints);
    console.log(
      written.length
        ? `Wrote:\n${written.map((file) => `  ${file}`).join("\n")}`
        : "The provider package already has all of its files.",
    );
  },
});
