import { describe, expect, it } from "vitest";
import { buildDeleteGraph, unblockLoops } from "../../src/delete-graph";

const edges = (byId: Record<string, string[]>) => new Map(Object.entries(byId));

function afterOf(graph: ReturnType<typeof buildDeleteGraph>) {
  return Object.fromEntries(graph.map(({ id, after }) => [id, after]));
}

describe("buildDeleteGraph", () => {
  it("makes each delete wait for the deletes of the records that depend on it", () => {
    expect(
      afterOf(
        buildDeleteGraph(
          ["log-group", "attachment", "fn", "role"],
          edges({
            "log-group": ["fn"],
            attachment: ["role"],
            fn: ["role"],
            role: [],
          }),
        ),
      ),
    ).toEqual({
      "log-group": [],
      attachment: [],
      fn: [{ id: "log-group", blocks: true }],
      role: [
        { id: "attachment", blocks: true },
        { id: "fn", blocks: true },
      ],
    });
  });

  it("leaves out an edge that points back in the order, which the order broke a loop at", () => {
    expect(
      afterOf(buildDeleteGraph(["a", "b"], edges({ a: ["b"], b: ["a"] }))),
    ).toEqual({ a: [], b: [{ id: "a", blocks: true }] });
  });

  it("ignores an edge to a record that is not in the order, and an edge to itself", () => {
    expect(
      afterOf(buildDeleteGraph(["a"], edges({ a: ["a", "kept"] }))),
    ).toEqual({ a: [] });
  });

  it("chains the deletes with the same key in order, as an ordering only", () => {
    expect(
      afterOf(
        buildDeleteGraph(
          ["a", "b", "c", "d"],
          edges({ a: ["b"], b: ["a"], c: ["a"], d: [] }),
          (id) => (id === "d" ? undefined : "loop"),
        ),
      ),
    ).toEqual({
      a: [],
      b: [{ id: "a", blocks: true }],
      c: [{ id: "b", blocks: false }],
      d: [],
    });
  });

  it("makes no cycle, whatever the edges", () => {
    const ids = ["a", "b", "c", "d", "e"];
    for (let seed = 0; seed < 200; seed++) {
      let state = seed + 1;
      const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
      const byId = Object.fromEntries(
        ids.map((id) => [id, ids.filter(() => random() < 0.4)]),
      );
      const graph = buildDeleteGraph(ids, edges(byId), (id) =>
        random() < 0.5 ? "chain" : id,
      );
      const position = new Map(ids.map((id, index) => [id, index]));
      for (const { id, after } of graph) {
        for (const earlier of after) {
          expect(position.get(earlier.id)!).toBeLessThan(position.get(id)!);
        }
      }
    }
  });
});

describe("unblockLoops", () => {
  // a and b use each other in state, and c uses a. Deleted in the order
  // c, a, b: a waits for c, and b for a.
  const recorded = edges({ a: ["b"], b: ["a"], c: ["a"] });
  const graph = () => buildDeleteGraph(["c", "a", "b"], recorded);

  it("makes every wait between records of the same loop ordering-only, and keeps a wait from outside the loop", () => {
    expect(afterOf(unblockLoops(graph(), recorded))).toEqual({
      c: [],
      a: [{ id: "c", blocks: true }],
      b: [{ id: "a", blocks: false }],
    });
  });

  it("keeps a wait in a loop that the predicate does not accept", () => {
    expect(afterOf(unblockLoops(graph(), recorded, () => false))).toEqual({
      c: [],
      a: [{ id: "c", blocks: true }],
      b: [{ id: "a", blocks: true }],
    });
    const unblocks: [string, string][] = [];
    unblockLoops(graph(), recorded, (earlier, later) => {
      unblocks.push([earlier, later]);
      return true;
    });
    // Asked only for the wait inside the loop, as the earlier record and
    // the later one.
    expect(unblocks).toEqual([["a", "b"]]);
  });

  it("finds the loops among the recorded edges, and not the edges of the graph", () => {
    // In the graph, b waits for a, but state records no loop.
    const ordered = buildDeleteGraph(["a", "b"], edges({ a: ["b"] }));
    expect(afterOf(unblockLoops(ordered, edges({ a: ["b"], b: [] })))).toEqual({
      a: [],
      b: [{ id: "a", blocks: true }],
    });
  });
});
