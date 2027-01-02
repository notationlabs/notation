import { join } from "node:path";
import { expect, it } from "vitest";
import { loadBlueprint, type Blueprint } from "../src/blueprint.ts";
import { generate } from "../src/draft.ts";

const installed = join(
  import.meta.dirname,
  "../../cloudflare/node_modules/@notation/blueprints-cloudflare",
);
const load = (path: string) => loadBlueprint(join(installed, `${path}.json`));
const code = (b: Blueprint, decisions: object) =>
  generate(b, { blueprint: b.id, deletes: "test data", ...decisions }).code;

it("repeats a field that it sends but isn't known to change", () => {
  const consumer = load("queues/queue-consumer");
  const choose = (script: object) =>
    code(consumer, {
      fields: {
        queue_id: { external: true },
        script_name: { external: true, ...script },
        dead_letter_queue: { external: true, clear: null },
        settings: { required: true },
      },
    });
  expect(() => choose({})).toThrow(
    /sends it, but the blueprint doesn't say that it changes it.*set replace to true/,
  );
  for (const choice of [
    { replace: true },
    { rejectReplace: "Keep the Worker." },
  ]) {
    const result = choose(choice);
    expect(result).toMatch(
      /const updateRequest = [^;]+Pick<\w+CreateParams, "Type" \| "ScriptName">[^;]+script_name: params\.ScriptName/,
    );
    expect(result).toMatch(/ScriptName: \{[^}]+immutable: true/);
  }
});

it("refuses an object whose member the update doesn't take", () => {
  const b = load("queues/queue-consumer");
  const script = b.fields.find((field) => field.name === "script_name")!;
  const { name: _, references: __, ...member } = script;
  const create = b.operations.find((op) => op.name === "create")!.steps[0]!;
  Object.assign(script, {
    type: "object",
    references: undefined,
    fields: [{ ...member, name: "tag", acceptedBy: create.oneOfCalls }],
  });
  expect(() =>
    code(b, {
      fields: {
        queue_id: { external: true },
        script_name: { replace: true },
        dead_letter_queue: { external: true, clear: null },
        settings: { required: true },
      },
    }),
  ).toThrow("does not accept script_name.tag");
});
