import { join } from "node:path";
import { expect, it } from "vitest";
import { loadBlueprint, type Blueprint } from "../src/blueprint.ts";
import { generate } from "../src/draft.ts";
import { bloodCode } from "../src/generate.ts";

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

it("asks whether the key is enough if the delete takes the field too", () => {
  const b = load("queues/queue-consumer");
  const remove = b.operations.find((op) => op.name === "delete")!.steps[0]!;
  b.calls
    .find((call) => call.name === remove.oneOfCalls[0])!
    .sends.push({ path: "script_name", field: "script_name", in: "query" });
  const choose = (script: object) =>
    code(b, {
      omitRequests: ["script_name"],
      fields: {
        queue_id: { external: true },
        script_name: { external: true, replace: true, ...script },
        dead_letter_queue: { external: true, clear: null },
        settings: { required: true },
      },
    });
  expect(() => choose({})).toThrow("set keyOnlyEvidence in fields.script_name");
  expect(choose({ keyOnlyEvidence: "The ID names one consumer." })).toContain(
    "script_name: params.ScriptName",
  );
});

it("repeats the field in Blood too", () => {
  const b = load("tunnels/route");
  const network = b.fields.find(({ name }) => name === "network")!;
  delete network.updatedBy;
  const choose = (choice: object) => {
    const { plan } = generate(b, {
      blueprint: b.id,
      deletes: "the route",
      newKeyEvidence: "Cloudflare refuses a route that exists.",
      fields: {
        network: choice,
        tunnel_id: { external: true },
        virtual_network_id: { external: true, required: true },
        comment: { required: true },
      },
    });
    return [...bloodCode([{ source: "route", plan }], [b]).values()].join("\n");
  };
  expect(() => choose({})).toThrow("set replace to true");
  expect(choose({ replace: true })).toMatch(
    /tunnels\.update_route\([^;]+?network: \.Some\(i\.text\("Network"\)\)/,
  );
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
