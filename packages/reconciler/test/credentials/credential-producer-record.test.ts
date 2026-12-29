/**
 * Deploy writes a producer's record when it mints a credential, before the
 * producer's operation. The record keeps the edges that it holds until the
 * operation succeeds, as the cloud still holds those edges.
 */
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type BaseResource,
} from "../helpers/resources";
import { expect, it } from "vitest";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

/**
 * A fake cloud with a dependency `D`, a producer `P` whose `Key` a rotate
 * replaces, and a consumer `C` that takes the key. A producer blocks the
 * delete of a dependency that it links to. Each update in `failing` fails
 * once.
 */
function defineWorld() {
  const live = new Map<string, { type: string; links: string[] }>();
  const failing = new Set<string>();
  let issued = 0;
  const define = (name: string, blocksDeleteOf: string[] = []) =>
    resource({
      type: `test/record-edges/${name}`,
      deletes: false,
      provider: "test",
      blocksDeleteOf: blocksDeleteOf.map((type) => `test/record-edges/${type}`),
    } as any)
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
        links: {
          presence: "optional",
          propertyType: "param",
          value: v.array(v.string()),
        },
        secret: {
          presence: "optional",
          propertyType: "param",
          sensitive: true,
          value: v.string(),
        },
        ...(name === "P"
          ? { Key: { propertyType: "credential", value: v.string() } }
          : {}),
      } as any)
      .defineOperations({
        create: async (params: any) => {
          live.set(params.name, { type: name, links: params.links ?? [] });
          issued += 1;
          return (name === "P" ? { Key: `key-${issued}` } : undefined) as any;
        },
        ...(name === "P"
          ? {
              rotate: {
                Key: async () => {
                  issued += 1;
                  return `key-${issued}`;
                },
              },
            }
          : {}),
        read: async (key: any) => {
          const found = live.get(key.name);
          if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
          return { name: key.name, links: found.links } as any;
        },
        update: async (key: any, _patch: any, params: any) => {
          if (failing.delete(key.name)) {
            throw new Error(`update ${key.name} failed`);
          }
          live.get(key.name)!.links = params.links ?? [];
        },
        delete: async (key: any) => {
          const found = live.get(key.name);
          if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
          const user = [...live.entries()].find(
            ([other, item]) =>
              other !== key.name &&
              item.type === "P" &&
              found.type === "D" &&
              item.links.includes(key.name),
          );
          if (user) throw new Error(`${key.name} is in use by ${user[0]}`);
          live.delete(key.name);
        },
      } as any);
  const D = define("D") as any;
  const P = define("P", ["D"]) as any;
  const C = define("C") as any;
  const registry = createResourceRegistry([D, P, C]);

  /** In the old code `p` links to `d`. In the next, `c` takes p's key. */
  function declare(code: "old" | "next"): BaseResource[] {
    const d: BaseResource = new D("d", { config: { name: "d" } });
    if (code === "old") {
      const p: BaseResource = new P("p", {
        config: { name: "p", links: [d.outputRef("name")] },
      });
      p.dependOn(d);
      return [d, p];
    }
    const p: BaseResource = new P("p", { config: { name: "p", links: [] } });
    const c: BaseResource = new C("c", {
      config: { name: "c", secret: (p.credentials as any).Key },
    });
    c.dependOn(p);
    return [p, c, d];
  }

  return { live, failing, registry, declare };
}

it("keeps a producer's edges in its record when the update after a rotation fails", async () => {
  const world = defineWorld();
  const runtime = createRuntime({ registry: world.registry });
  try {
    await runtime.deploy("old", world.declare("old"));

    // The rotation for `c` writes p's record, and p's update then fails, so
    // `p` still links to `d`.
    world.failing.add("p");
    await expect(
      runtime.nextProcess("next", world.declare("next")),
    ).rejects.toThrow("update p failed");
    expect(world.live.get("p")!.links).toEqual(["d"]);
    expect((await runtime.state.get("p"))!.dependsOn).toEqual(["d"]);

    // Destroy orders the deletes by the edges in state.
    await runtime.destroy("destroy", world.declare("next"));
    expect([...world.live.keys()]).toEqual([]);
  } finally {
    runtime.close();
  }
});
