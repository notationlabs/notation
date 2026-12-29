import { readFileSync } from "node:fs";
import { defineCommand } from "@pokit/core";
import { viewBlueprint } from "@notation/blueprints-viewer";
import { z } from "zod";
import { installedBlueprint } from "./_lib/blueprints";

export const command = defineCommand({
  label: "Print an outline of an installed blueprint, or a part of it",
  context: {
    args: {
      from: "args",
      schema: z.array(z.string()).default([]),
      description:
        "Blueprint ID and optional section or claim group, such as cloudflare/r2/bucket limits",
    },
    facts: {
      from: "flag",
      schema: z.boolean().optional(),
      description:
        "Write out the notes, limits, errors and other facts in the outline",
    },
    full: {
      from: "flag",
      schema: z.boolean().optional(),
      description: "Show the whole blueprint",
    },
    details: {
      from: "flag",
      schema: z.boolean().optional(),
      description: "Include all statements and citations in the selection",
    },
    field: {
      from: "flag",
      schema: z.string().optional(),
      description: "Show only the field at this path, such as cors.rules",
    },
    call: {
      from: "flag",
      schema: z.string().optional(),
      description: "Show only the call with this name",
    },
    error: {
      from: "flag",
      schema: z.string().optional(),
      description: "Show only the errors with this code",
    },
    operation: {
      from: "flag",
      schema: z.string().optional(),
      description: "Show only this operation, such as delete",
    },
  },
  run: async (_r, { context }) => {
    const { args, ...options } = context;
    const [id, section, ...rest] = args;
    if (!id || rest.length)
      throw new Error("Expected a blueprint ID and an optional section or @ID");
    const blueprint = JSON.parse(readFileSync(installedBlueprint(id), "utf8"));
    console.log(viewBlueprint(blueprint, { ...options, section }));
  },
});
