import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { defineCommand } from "@pokit/core";
import { viewBlueprint } from "@notation/blueprints-viewer";
import { z } from "zod";

/**
 * Returns the file of the blueprint that the provider package has installed,
 * so that the text describes the client that the resource calls.
 */
function installedBlueprint(id: string) {
  const [provider = "", service = "", name = "", ...rest] = id.split("/");
  const scope = path.join("packages", provider, "node_modules/@notation");
  const dir =
    provider === "aws"
      ? path.join(scope, `blueprints-aws-${service}`)
      : path.join(scope, `blueprints-${provider}`, service);
  const file = path.join(dir, `${name}.json`);
  if (name && !rest.length && existsSync(file)) return file;
  const names = existsSync(dir)
    ? readdirSync(dir)
        .filter((entry) => entry.endsWith(".json") && entry !== "package.json")
        .map((entry) => `${provider}/${service}/${path.parse(entry).name}`)
    : [];
  throw new Error(
    `No blueprint ${id} is installed. ` +
      (names.length
        ? `Choose from: ${names.join(", ")}`
        : "Give an ID such as cloudflare/r2/bucket, and check that the provider package depends on the service's blueprints."),
  );
}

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
