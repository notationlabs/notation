import {
  clearSensitiveValues,
  hideSensitive,
  resource,
} from "@notation/resource";
import { graphSession } from "src/orchestrator/serve-graph";
import * as v from "valibot";
import { expect, it } from "vitest";

const text = { propertyType: "param", value: v.string() } as const;
const Note = resource<{
  Key: { Name: string };
  CreateParams: { Name: string; Code: string; Text: string };
  UpdateParams: { Code: string; Text: string };
  ReadResult: { Name: string };
}>({ deletes: false, type: "test/graph/Note", provider: "test" })
  .defineSchema({
    Name: { ...text, presence: "required", primaryKey: true, immutable: true },
    Code: { ...text, presence: "required", sensitive: true },
    Text: { ...text, presence: "required" },
  })
  .defineOperations({
    create: async () => {},
    update: async () => {},
    delete: async () => {},
  });

it("names the params that take a sensitive output, and the output that has only a hash", async () => {
  const { manifest, answer } = await graphSession({
    app: "shop",
    stage: "prod",
    declare: () => {
      const vault = new Note("vault", {
        config: { Name: "vault", Code: "private-code", Text: "plain" },
      });
      new Note("copy", {
        config: {
          Name: "copy",
          Code: "private-copy",
          Text: vault.outputRef("Code").map((code) => `${code}!`),
        },
      });
    },
  } as never);
  const [vault, copy] = manifest.resources;
  expect(vault!.protected).toBeUndefined();
  expect(copy!.protected).toEqual(["Text"]);

  const output = { Name: "vault", Code: "private-code", Text: "plain" };
  const ask = (values: object) =>
    answer({ id: copy!.id, outputs: { [vault!.id]: values } } as never);
  await expect(ask(output)).resolves.toMatchObject({
    params: { Name: "copy", Text: "private-code!" },
  });

  const subject = { qualifiedId: vault!.id, schema: Note.schema };
  const stored = hideSensitive(subject, output);
  clearSensitiveValues();
  await expect(ask(stored)).resolves.toEqual({
    missing: { resource: vault!.id, name: "Code" },
  });
});
