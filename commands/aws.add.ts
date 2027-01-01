import { defineCommand } from "@pokit/core";
import { z } from "zod";
import { addAwsServices } from "./_lib/aws-services";

export const command = defineCommand({
  label:
    "Add optional services to @notation/aws, before their resources are written",
  context: {
    args: {
      from: "args",
      schema: z.array(z.string()).default([]),
      description:
        "Services by the name in their blueprint package, such as ecr for @notation/blueprints-aws-ecr",
    },
  },
  run: async (_r, { context }) => {
    const wrong = context.args.filter((name) => !/^[a-z0-9-]+$/.test(name));
    if (!context.args.length || wrong.length) {
      throw new Error(
        `Expected names of services, such as ecr. ${wrong.join(", ")}`.trim(),
      );
    }
    const added = await addAwsServices(context.args);
    console.log(
      added.length
        ? `Added ${added.join(", ")}.`
        : "These services were already added.",
    );
  },
});
