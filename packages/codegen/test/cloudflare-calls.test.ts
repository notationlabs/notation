import { join } from "node:path";
import { describe, expect, it } from "vitest";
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

describe("the update of a Cloudflare resource", () => {
  const secrets =
    "/accounts/{account_id}/secrets_store/stores/{store_id}/secrets";
  const secret = load("secrets-store/secret");
  const decisions = {
    deletedStates: { status: ["deleted"] },
    newKeyEvidence: "The answer lists only the secret of the request.",
    fields: {
      store_id: { external: true },
      value: { required: true },
      comment: { required: true },
      scopes: { required: true },
    },
    deleteCall: `DELETE ${secrets}/{secret_id}`,
  };
  const updateCalls: [string] = [`PATCH ${secrets}/{secret_id}`];

  it("is made by the calls that the decisions list", () => {
    expect(() => code(secret, decisions)).toThrow("updateCalls");
    expect(code(secret, { ...decisions, updateCalls })).toMatch(
      /update: async [^]+secretsStore\.updateSecret\(updateRequest\(key, params\)\)/,
    );
  });

  it("can be several calls, but not in Blood", () => {
    const route = load("tunnels/route");
    const routes = "/accounts/{account_id}/teamnet/routes/{route_id}";
    const patch = route.calls.find((call) => call.name === `PATCH ${routes}`)!;
    delete patch.requiresAtLeastOneOf;
    const put = `PUT ${routes}/comment`;
    route.calls.push({
      ...patch,
      name: put,
      clientFunction: "updateRouteComment",
      sends: patch.sends.filter(
        (entry) => entry.in === "path" || entry.path === "comment",
      ),
    });
    patch.sends = patch.sends.filter(({ path }) => path !== "comment");
    const comment = route.fields.find((field) => field.name === "comment")!;
    comment.updatedBy = [put];
    route.operations
      .find((op) => op.name === "update")!
      .steps.push({ oneOfCalls: [put], when: "the comment changes" });
    const { code: source, plan } = generate(route, {
      blueprint: route.id,
      deletes: "the route",
      newKeyEvidence: "Cloudflare refuses a route that exists.",
      updateCalls: [patch.name, put],
      fields: {
        tunnel_id: { external: true },
        virtual_network_id: { external: true, required: true },
        comment: { required: true },
      },
    });
    expect(plan.operations.laterUpdates).toHaveLength(1);
    expect(source).toContain("const updateRouteCommentRequest = (");
    expect(() => bloodCode([{ source: "route", plan }], [route])).toThrow(
      "several updates",
    );
  });

  it("is refused if the call might add to a value", () => {
    const b = JSON.parse(
      JSON.stringify(secret).replaceAll(
        `PATCH ${secrets}/{secret_id}`,
        `POST ${secrets}/{secret_id}`,
      ),
    ) as Blueprint;
    expect(() =>
      code(b, { ...decisions, updateCalls: [`POST ${secrets}/{secret_id}`] }),
    ).toThrow("might add to");
    // A PATCH can add to a list too.
    const added = structuredClone(secret);
    for (const entry of added.calls.flatMap((call) =>
      call.name === updateCalls[0] ? call.sends : [],
    )) {
      if (entry.path === "scopes") entry.path = "add_scopes";
    }
    expect(() => code(added, { ...decisions, updateCalls })).toThrow(
      "changes only a part of scopes, with add_scopes",
    );
  });

  it("can leave out a call that the delete needs first", () => {
    const b = structuredClone(secret);
    const { steps } = b.operations.find((op) => op.name === "delete")!;
    steps[0]!.dependsOn = { calls: updateCalls, claims: {} as never };
    steps.unshift({ oneOfCalls: updateCalls, when: "The secret is in use." });
    const chosen = { ...decisions, updateCalls };
    expect(() => code(b, chosen)).toThrow(
      "The secret is in use. Set beforeDelete to false to let the delete fail",
    );
    expect(code(b, { ...chosen, beforeDelete: false })).toBe(
      code(secret, chosen),
    );
  });

  it("is refused if the decisions leave out a call that changes a field", () => {
    expect(() => code(secret, { ...decisions, updateCalls: [] })).toThrow(
      "Cannot determine how to update",
    );
  });
});

it("leaves out a Cloudflare call only if it is conditional or a read", () => {
  const list = load("gateway/list");
  const items = list.fields.find((field) => field.name === "items")!;
  items.fields = items.fields!.filter((field) => field.role !== "output");
  const at = "/accounts/{account_id}/gateway/lists/{list_id}";
  const decisions = {
    updateCall: `PUT ${at}`,
    fields: {
      description: { required: true },
      items: { required: true },
      name: { required: true },
    },
  };
  expect(() => code(list, decisions)).toThrow(`set readCall to GET ${at}`);
  expect(code(list, { ...decisions, readCall: `GET ${at}` })).toContain(
    "gateway.getList(",
  );

  const b = structuredClone(list);
  const { steps } = b.operations.find((op) => op.name === "delete")!;
  steps.unshift({ oneOfCalls: [`GET ${at}`] });
  expect(() =>
    code(b, {
      ...decisions,
      readCall: `GET ${at}`,
      deleteCall: `DELETE ${at}`,
    }),
  ).toThrow("Expected a single delete call");
});
