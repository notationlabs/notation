import { expect, it } from "vitest";
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  type BaseResource,
} from "../helpers/resources";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Declaration = { a: string | null; link: "a" | "b" | null };
type Fault = "before" | "accepted" | "read" | "crash";
type Branch = "deploy" | "destroy" | "replay";
type History = {
  old: Declaration;
  next: Declaration;
  last: Declaration;
  fault: Fault;
  branch: Branch;
  drift: boolean;
};

function* histories(): Generator<History> {
  for (const drift of [true, false]) {
    for (const a of [null, "one"]) {
      const old = { a, link: null };
      const next = { a: "one", link: "a" } as const;
      for (const fault of ["before", "accepted", "read", "crash"] as const) {
        for (const last of [
          next,
          { a: "two", link: null },
          { a: "one", link: "b" },
          { a: null, link: null },
        ] as const) {
          for (const branch of ["deploy", "destroy"] as const) {
            yield { old, next, last, fault, branch, drift };
          }
        }
        if (fault === "crash") {
          yield { old, next, last: next, fault, branch: "replay", drift };
        }
      }
    }
  }
}

async function run({ old, next, last, fault, branch, drift }: History) {
  const live = new Map<string, string>();
  let armed = false;
  let fired = false;
  let outage = false;
  let writes = 0;
  const mutate = (name: string, link: string, create: boolean) => {
    const inject = armed && !fired && name === "one";
    if (inject && fault === "before") {
      fired = true;
      throw new Error("injected refusal");
    }
    if (live.has(name) === create) throw new Error("wrong identity " + name);
    if (link && !live.has(link)) throw new Error("missing target " + link);
    live.set(name, link);
    writes++;
    if (inject && fault === "accepted") {
      fired = true;
      if (!create) throw new Error("lost update reply");
      outage = true;
      throw new ResourceCreationUnknownError("lost create reply");
    }
    if (inject && fault === "read") outage = true;
  };
  const R = resource<{
    Key: { name: string };
    CreateParams: { name: string; link: string };
    UpdateParams: { link: string };
    ReadResult: { name: string; link: string; revision: string };
  }>({
    type: "test/history/item",
    deletes: false,
    provider: "test",
    blocksDeleteOf: ["test/history/item"],
  })
    .defineSchema({
      name: {
        propertyType: "param",
        immutable: true,
        primaryKey: true,
        presence: "required",
        value: v.string(),
      },
      link: { propertyType: "param", presence: "required", value: v.string() },
      revision: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
    })
    .defineOperations({
      create: async ({ name, link }) => mutate(name, link, true),
      update: async ({ name }, _, { link }) => mutate(name, link, false),
      read: async ({ name }) => {
        if (name === "one" && outage) {
          fired = true;
          throw new Error("lost read");
        }
        const link = live.get(name);
        if (link === undefined) throw new ResourceNotFoundError("absent");
        return { name, link, revision: "at:" + link };
      },
      delete: async ({ name }) => {
        if ([...live.values()].includes(name))
          throw new Error("in use " + name);
        live.delete(name);
        writes++;
      },
    });
  const declare = ({ a, link }: Declaration): BaseResource[] => {
    const item = (
      id: string,
      name: string,
      target?: InstanceType<typeof R>,
    ) => {
      const result = new R(id, {
        config: { name, link: target ? target.outputRef("name") : "" },
      });
      if (target) result.dependOn(target);
      return result;
    };
    if (link === "b") {
      const root = item("a", a!);
      return [root, item("b", "b", root)];
    }
    const b = item("b", "b");
    return a ? [b, item("a", a, link ? b : undefined)] : [b];
  };
  const rt = createRuntime({
    registry: createResourceRegistry([R]),
    driftDetection: drift,
    ...(fault !== "crash"
      ? {}
      : old.a
        ? { crashAfterStep: /notation:deploy:a:update:remote:attempt:0$/ }
        : { crashBeforeSettle: "notation:create:second:a:0" }),
  });
  const failures: string[] = [];
  async function check(where: string, final?: Declaration) {
    const rows = await rt.state.values();
    for (const [name, target] of live) {
      const row = rows.find((r) => r.output.name === name);
      if (!row) {
        failures.push(where + ":untracked");
        continue;
      }
      // Acknowledged writes require exact evidence. Only an unknown outcome
      // can explain an edge that appears solely in the attempted set.
      const edges = [
        ...(row.dependsOn ?? []),
        ...(!final && fault !== "read"
          ? (row.pendingUpdate?.dependsOn ?? [])
          : []),
      ];
      if (target && !edges.includes(target === "b" ? "b" : "a"))
        failures.push(where + ":lost-edge");
      if (!final && fault === "read" && name === "one") {
        if (
          !row.needsRead ||
          row.params.link !== target ||
          row.pendingUpdate ||
          row.lastOperation !== (old.a ? "update" : "create")
        )
          failures.push("before:lost-acknowledgment");
      }
      if (final && edges.length !== (target ? 1 : 0))
        failures.push("after:extra-edge");
      if (
        final &&
        (row.output.revision !== "at:" + target ||
          row.params.link !== target ||
          row.needsRead ||
          row.pendingUpdate ||
          row.lastOperation === "creating")
      )
        failures.push(where + ":stale");
    }
    if (final) {
      const expected = new Map([["b", final.link === "b" ? final.a! : ""]]);
      if (final.a) expected.set(final.a, final.link === "a" ? "b" : "");
      if (
        rows.length !== expected.size ||
        live.size !== expected.size ||
        [...expected].some(([name, link]) => live.get(name) !== link)
      )
        failures.push(where + ":wrong-cloud");
    }
  }
  try {
    await rt.deploy("first", declare(old));
    armed = true;
    let error: unknown;
    for (let i = 0; i < 12; i++) {
      try {
        const result = await rt.nextProcess("second", declare(next));
        if (result.status !== "suspended") break;
        rt.advance(1200);
      } catch (e) {
        error = e;
        break;
      }
    }
    if (fault === "crash")
      expect(String(error)).toContain("simulated process crash");
    else {
      expect(fired).toBe(true);
      expect(String(error)).toMatch(
        /injected refusal|lost update reply|lost read|still unknown/,
      );
    }
    await check("before");
    const beforeRetry = writes;
    armed = outage = false;
    await rt.abandon("second");
    try {
      if (branch !== "destroy") {
        const result = await rt.nextProcess(
          branch === "replay" ? "second" : "third",
          declare(last),
        );
        expect(result.status).toBe("completed");
        if (
          (branch === "replay" || (fault === "read" && last === next)) &&
          writes !== beforeRetry
        )
          failures.push("repeated-mutation");
        await check("after", last);
        const count = writes;
        expect((await rt.nextProcess("quiet", declare(last))).status).toBe(
          "completed",
        );
        if (writes !== count) failures.push("extra-write");
      }
      expect((await rt.destroy("end", declare(last))).status).toBe("completed");
      if (live.size || (await rt.state.values()).length)
        failures.push("destroy:left");
    } catch (e) {
      failures.push("retry:" + (e as Error).message.split("\n")[0]);
    }
    return failures;
  } finally {
    rt.close();
  }
}

it("keeps mutation evidence across changes of declaration", async () => {
  const cases = [...histories()];
  const bad = [];
  const counts: Record<string, number> = {};
  for (const h of cases) {
    const failures = await run(h);
    if (failures.length) bad.push({ ...h, failures });
    for (const f of failures) {
      const key = `${h.old.a ? "update" : "create"}:${h.fault}:${f}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  console.log({ reached: cases.length, failed: bad.length, counts });
  expect(bad).toEqual([]);
}, 120000);

it("uses the original lookup attribute for an unfinished provider-assigned key", async () => {
  const names = new Map<string, string>();
  const lookups: string[] = [];
  const Item = resource<{
    Key: { id: string };
    CreateParams: { label: string };
    UpdateParams: { label: string };
    ReadResult: { id: string; label: string };
  }>({ type: "test/history/assigned", deletes: false, provider: "test" })
    .defineSchema({
      id: {
        propertyType: "computed",
        primaryKey: true,
        presence: "required",
        value: v.string(),
      },
      label: { propertyType: "param", presence: "required", value: v.string() },
    })
    .defineOperations({
      create: async ({ label }) => {
        const id = String(names.size + 1);
        names.set(id, label);
        return { id };
      },
      find: async ({ label }) => {
        lookups.push(label);
        for (const [id, current] of names) if (current === label) return { id };
        throw new ResourceNotFoundError("missing");
      },
      read: async ({ id }) => ({ id, label: names.get(id)! }),
      update: async ({ id }, _, { label }) => {
        names.set(id, label);
      },
      delete: async ({ id }) => {
        names.delete(id);
      },
    });
  const rt = createRuntime({
    crashBeforeSettle: "notation:create:first:item:0",
  });
  const declare = (label: string) => [new Item("item", { config: { label } })];
  try {
    await expect(rt.deploy("first", declare("old"))).rejects.toThrow(
      "simulated process crash",
    );
    await rt.abandon("first");
    await rt.nextProcess("second", declare("new"));
    expect(lookups).toEqual(["old", "old"]);
    expect([...names]).toEqual([["1", "new"]]);
    await rt.destroy("end", declare("new"));
    expect(names.size).toBe(0);
  } finally {
    rt.close();
  }
});

it("replays recovery of a failed read without mutating again or inventing a key", async () => {
  const calls: string[] = [];
  let available = false;
  const Item = resource<{
    Key: { id: string };
    CreateParams: { label: string };
    UpdateParams: {};
    ReadResult: { id: string; label: string; revision: string };
  }>({ type: "test/history/read", deletes: false, provider: "test" })
    .defineSchema({
      id: {
        propertyType: "computed",
        primaryKey: true,
        presence: "required",
        value: v.string(),
      },
      label: {
        propertyType: "param",
        immutable: true,
        presence: "required",
        value: v.string(),
      },
      revision: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
    })
    .defineOperations({
      create: async () => {
        calls.push("create");
        return { id: "assigned" };
      },
      read: async ({ id }) => {
        calls.push("read:" + id);
        if (!available) throw new Error("not available");
        return { id, label: "v", revision: "fresh" };
      },
      delete: async ({ id }) => {
        calls.push("delete:" + id);
      },
    });
  const rt = createRuntime({
    crashAfterStep: /:unfinished:read:remote:attempt:0$/,
    driftDetection: false,
  });
  const declare = () => [new Item("item", { config: { label: "v" } })];
  try {
    await expect(rt.deploy("first", declare())).rejects.toThrow(
      "not available",
    );
    expect(await rt.state.get("item")).toMatchObject({
      needsRead: true,
      output: { id: "assigned" },
    });
    available = true;
    await expect(rt.nextProcess("second", declare())).rejects.toThrow(
      "simulated process crash",
    );
    await rt.abandon("second");
    await rt.nextProcess("second", declare());
    expect((await rt.state.get("item"))?.needsRead).toBeUndefined();
    expect((await rt.state.get("item"))?.output.revision).toBe("fresh");
    await rt.destroy("end", declare());
    expect(calls).toEqual([
      "create",
      "read:assigned",
      "read:assigned",
      "delete:assigned",
    ]);
  } finally {
    rt.close();
  }
});
