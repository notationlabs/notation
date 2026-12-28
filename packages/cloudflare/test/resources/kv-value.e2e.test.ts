import { expect, it } from "vitest";
import { matchError } from "@notation/blueprints-core";
import { kv } from "src/api/kv";
import {
  accountId,
  describeE2e,
  kvNamespacesWithPrefix,
  runPrefix,
  useProject,
} from "../e2e";

/**
 * Returns the text of the key, or `undefined` if the namespace has no such
 * key.
 */
async function getText(namespaceId: string, key: string) {
  try {
    const { body } = await kv.getValue({
      account_id: accountId,
      namespace_id: namespaceId,
      key_name: key,
    });
    return new TextDecoder().decode(body);
  } catch (error) {
    const known = matchError(error, kv.getValue);
    if (known?.kind === "not found" && known.code === "10009") return undefined;
    throw error;
  }
}

const infraModule = (title: string, key: string, value: string) => `
  import { kv } from "@notation/cloudflare/resources";

  const namespace = new kv.KVNamespace("config", { config: { Title: "${title}" } });

  new kv.KVValue("config:routes", {
    config: { Key: "${key}", Value: ${JSON.stringify(value)} },
    dependencies: { namespace },
  });
`;

// KV is eventually consistent, so a read can show a deleted key for about
// 60 seconds.
const consistency = { timeout: 90_000, interval: 3_000 };

describeE2e("KVValue", () => {
  const project = useProject();
  const title = `${runPrefix}-config`;
  let namespaceId: string;

  it("writes the value on deploy", async () => {
    project.write(
      "infra/main.ts",
      infraModule(title, "routes", '{\n  "a": 1\n}'),
    );
    await project.notation("deploy");

    const namespaces = await kvNamespacesWithPrefix(runPrefix);
    expect(namespaces.map((namespace) => namespace.title)).toEqual([title]);
    namespaceId = namespaces[0]!.id;
    expect(JSON.parse((await getText(namespaceId, "routes"))!)).toEqual({
      a: 1,
    });
  });

  it("updates the value in place", async () => {
    project.write("infra/main.ts", infraModule(title, "routes", '{"a":2}'));
    await project.notation("deploy");

    expect(await getText(namespaceId, "routes")).toBe('{"a":2}');
  });

  it("writes the value again with --replace", async () => {
    const plan = await project.plan([
      "--replace",
      "cloudflare:kv-value:config:routes",
    ]);
    const node = plan.nodes.find(
      ({ id }: { id: string }) => id === "cloudflare:kv-value:config:routes",
    )!;
    expect(node).toMatchObject({ replaceOrder: "delete-first" });
    await project.notation([
      "deploy",
      "--replace",
      `cloudflare:kv-value:config:routes@${node.instanceHash}`,
    ]);

    await expect
      .poll(() => getText(namespaceId, "routes"), consistency)
      .toBe('{"a":2}');
  });

  it("writes the new key and deletes the old one when the key changes", async () => {
    project.write("infra/main.ts", infraModule(title, "routes-v2", '{"a":2}'));
    await project.notation("deploy");

    expect(await getText(namespaceId, "routes-v2")).toBe('{"a":2}');
    await expect
      .poll(() => getText(namespaceId, "routes"), consistency)
      .toBeUndefined();
  });

  it("refuses to change to a key that already exists, and leaves its value", async () => {
    await kv.putValue({
      account_id: accountId,
      namespace_id: namespaceId,
      key_name: "taken",
      value: new TextEncoder().encode("theirs"),
    });
    project.write("infra/main.ts", infraModule(title, "taken", '{"a":2}'));

    // Off a terminal the CLI writes NDJSON, which escapes the quotes.
    await expect(project.notation("deploy")).rejects.toThrow(
      /already has the key \\?"taken\\?"/,
    );
    expect(await getText(namespaceId, "taken")).toBe("theirs");
  });

  it("deletes the key and the namespace on destroy", async () => {
    await project.notation("destroy");

    expect(await kvNamespacesWithPrefix(runPrefix)).toEqual([]);
  });
});
