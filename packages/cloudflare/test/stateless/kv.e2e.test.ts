import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { kv } from "src/api/kv";
import {
  accountId,
  api,
  describeE2e,
  kvNamespacesWithPrefix,
  useProject,
} from "../e2e";

describeE2e("Stateless KV", () => {
  const project = useProject({ state: false });
  const title = `${project.scope}config`;
  const namespaces = async () =>
    (await kvNamespacesWithPrefix(title)).filter((n) => n.title === title);

  it("rediscovers the namespace, updates its value and leaves it alone when removed from code", async () => {
    expect(await namespaces()).toEqual([]);
    project.onCleanup(async () => {
      for (const { id } of await namespaces()) {
        const deleted = await api("DELETE", `/storage/kv/namespaces/${id}`);
        expect(deleted.success).toBe(true);
      }
    });
    const deploy = async (value: string) => {
      project.write(
        "infra/main.ts",
        `
        import { kv } from "@notation/cloudflare/stateless";
        const namespace = new kv.KVNamespace("config", {config:{Title:"${title}"}});
        new kv.KVValue("theme", {config:{Key:"theme", Value:"${value}"}, dependencies:{namespace}});
      `,
      );
      const events = await project.notation(["deploy", "--json"]);
      return events
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((event) => event.event === "reconciler.deploy.decision")
        .map((event) => event.decision);
    };

    expect(await deploy("dark")).toEqual(["create", "create"]);
    const created = await namespaces();
    expect(created).toHaveLength(1);
    const read = async () => {
      const { body } = await kv.getValue({
        account_id: accountId,
        namespace_id: created[0]!.id,
        key_name: "theme",
      });
      return new TextDecoder().decode(body);
    };

    expect(await read()).toBe("dark");
    expect(await deploy("dark")).toEqual(["noop", "noop"]);
    expect(await deploy("light")).toEqual(["noop", "update"]);
    project.write("infra/main.ts", "export {};");
    await project.notation("deploy");
    expect(await namespaces()).toEqual(created);
    expect(await read()).toBe("light");
    expect(existsSync(join(project.root, ".notation/workflows.db"))).toBe(
      false,
    );
  });
});
