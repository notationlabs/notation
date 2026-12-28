/**
 * Histories in which an update moves the link of `a` from `b` to `c`, and
 * fails before it, loses its reply, cannot read back, or stops the process.
 * The next deploy has new code, or a destroy follows. With `both`, `a`
 * depends on `b` and `c` in every version of the code, so its dependencies do
 * not show which one the link uses.
 *
 * Runs the histories with `both`, and every tenth of the others. With
 * `OPERATION_RETARGET=all`, it runs all 752, which takes about 30 seconds.
 */
import { expect, it } from "vitest";
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type BaseResource,
} from "../helpers/resources";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Fault = "before" | "accepted" | "read" | "crash";
type Links = Record<string, string>;
type History = {
  last: Links;
  renamed: string;
  fault: Fault;
  drift: boolean;
  destroy: boolean;
  both: boolean;
};

function* histories(): Generator<History> {
  const links: Links[] = [];
  for (const a of ["", "b", "c"])
    for (const b of ["", "a", "c"])
      for (const c of ["", "a", "b"]) {
        const row: Links = { a, b, c };
        if (!Object.keys(row).some((id) => row[row[row[id]!]!]!))
          links.push(row);
      }
  links.push({ a: "b", b: "" }, { a: "c", c: "" }, { b: "c", c: "" }, {});
  for (const drift of [false, true])
    for (const fault of ["before", "accepted", "read", "crash"] as const) {
      for (const last of links) {
        yield { last, renamed: "", fault, drift, destroy: true, both: false };
        for (const renamed of ["", "b", "c", "bc"].filter((s) =>
          [...s].every((id) => id in last),
        ))
          yield { last, renamed, fault, drift, destroy: false, both: false };
      }
      yield {
        last: { a: "b", b: "", c: "" },
        renamed: "",
        fault,
        drift,
        destroy: false,
        both: true,
      };
    }
}

async function run({ last, renamed, fault, drift, destroy, both }: History) {
  const trace: string[] = [];
  const live = new Map<string, string>();
  let armed = false;
  let fired = false;
  let outage = false;
  let writes = 0;
  const mutate = (name: string, link: string, create: boolean) => {
    trace.push((create ? "create " : "update ") + name + ":" + link);
    const inject = armed && !fired && name === "a";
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
      throw new Error("lost update reply");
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
        if (name === "a" && outage) {
          fired = true;
          throw new Error("lost read");
        }
        const link = live.get(name);
        if (link === undefined) throw new ResourceNotFoundError("absent");
        return { name, link, revision: "at:" + link };
      },
      delete: async ({ name }) => {
        trace.push("delete " + name);
        if ([...live.values()].includes(name))
          throw new Error("in use " + name);
        live.delete(name);
        writes++;
      },
    });
  const declare = (links: Links, rename = ""): BaseResource[] => {
    const items = new Map<string, InstanceType<typeof R>>();
    function make(id: string): InstanceType<typeof R> {
      const found = items.get(id);
      if (found) return found;
      const target = links[id] ? make(links[id]!) : undefined;
      const item = new R(id, {
        config: {
          name: id + (rename.includes(id) ? "2" : ""),
          link: target ? target.outputRef("name") : "",
        },
      });
      if (both && id === "a") {
        item.dependOn(make("b"));
        item.dependOn(make("c"));
      } else if (target) item.dependOn(target);
      items.set(id, item);
      return item;
    }
    return Object.keys(links).map(make);
  };
  const rt = createRuntime({
    registry: createResourceRegistry([R]),
    driftDetection: drift,
    ...(fault === "crash"
      ? { crashAfterStep: /notation:deploy:a:update:remote:attempt:0$/ }
      : {}),
  });
  const failures: string[] = [];
  const key = (id: string) => id && id + (renamed.includes(id) ? "2" : "");
  async function check(final: boolean) {
    const rows = await rt.state.values();
    const where = final ? "after" : "before";
    for (const [name, link] of live) {
      const row = rows.find((r) => r.output.name === name);
      if (!row) {
        failures.push(where + ":untracked");
        continue;
      }
      const edges = [
        ...(row.dependsOn ?? []),
        ...(!final && fault !== "read"
          ? (row.pendingUpdate?.dependsOn ?? [])
          : []),
      ];
      if (link && !edges.includes(link[0]!))
        failures.push(where + ":lost-edge");
      if (
        !final &&
        name === "a" &&
        fault === "read" &&
        (!row.needsRead || row.params.link !== link)
      )
        failures.push("before:lost-ack");
      if (
        final &&
        (row.params.link !== link ||
          row.output.revision !== "at:" + link ||
          row.needsRead ||
          row.pendingUpdate ||
          row.retired?.length)
      )
        failures.push("after:stale");
    }
    if (
      final &&
      (rows.length !== Object.keys(last).length ||
        live.size !== rows.length ||
        Object.entries(last).some(([id, to]) => live.get(key(id)) !== key(to)))
    )
      failures.push("after:wrong-cloud");
  }
  try {
    await rt.deploy("first", declare({ a: "b", b: "", c: "" }));
    armed = true;
    let error: unknown;
    try {
      await rt.nextProcess("second", declare({ a: "c", b: "", c: "" }));
    } catch (e) {
      error = e;
    }
    if (fault !== "crash") expect(fired).toBe(true);
    expect(String(error)).toMatch(
      /simulated process crash|injected refusal|lost update reply|lost read/,
    );
    expect(live.get("a")).toBe(fault === "before" ? "b" : "c");
    await check(false);
    armed = outage = false;
    await rt.abandon("second");
    trace.push("retry");
    const before = await rt.state.get("a");
    try {
      if (!destroy) {
        expect(
          (await rt.nextProcess("third", declare(last, renamed))).status,
        ).toBe("completed");
        await check(true);
        trace.push("after:" + JSON.stringify([...live]));
        const count = writes;
        expect(
          (await rt.nextProcess("quiet", declare(last, renamed))).status,
        ).toBe("completed");
        if (count !== writes) failures.push("after:extra-write");
      }
      expect((await rt.destroy("end", declare(last, renamed))).status).toBe(
        "completed",
      );
      if (live.size || (await rt.state.values()).length)
        failures.push("end:left");
    } catch (e) {
      failures.push("retry:" + String(e).split("\n")[0]);
    }
    return { failures, trace, before, live: [...live] };
  } finally {
    rt.close();
  }
}

it("keeps track of which resource a link uses after an interrupted update", async () => {
  const bad = [];
  const all = [...histories()];
  expect(all).toHaveLength(752);
  const selected =
    process.env.OPERATION_RETARGET === "all"
      ? all
      : all.filter(({ both }, index) => both || index % 10 === 0);
  expect(selected.filter(({ both }) => both)).toHaveLength(8);
  for (const history of selected) {
    const result = await run(history);
    if (result.failures.length) bad.push({ ...history, ...result });
  }
  expect(bad).toEqual([]);
}, 120_000);
