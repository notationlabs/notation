import * as v from "valibot";
import { resource } from "./helpers/resources";
import { describe, expect, it, vi } from "vitest";
import type { ReconcilerEvent } from "../src/events";
import { createRuntime } from "./helpers/deployment-runtime";

describe("drift detection and repair", () => {
  it("emits drift detection and repairs remote drift with update", async () => {
    let remote = { name: "expected" };
    const updateSpy = vi.fn(async () => {
      remote = { name: "expected" };
    });
    const DriftResource = resource({
      type: "test/durable/drift",
      deletes: false,
      provider: "test",
    })
      // Cast: a resource declared without API types constrains every schema
      // key to be a key of an `any` API schema, which no named key satisfies.
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        read: async () => remote,
        update: updateSpy,
        delete: async () => undefined,
      });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new DriftResource("drifted", { config: { name: "expected" } })],
      "drift-repair",
      { driftDetection: true, emit: (event) => void events.push(event) },
    );

    await runtime.run("deploy-1");
    remote = { name: "drifted" };
    await runtime.run("deploy-2");

    expect(updateSpy).toHaveBeenCalledOnce();
    expect(
      events.find((event) => event.event === "reconciler.drift.detected"),
    ).toMatchObject({ resourceId: "drifted", diff: { name: "expected" } });
    expect(
      events.filter(
        (event) =>
          event.event === "reconciler.deploy.decision" &&
          event.decision === "drift-update",
      ),
    ).toHaveLength(1);
    runtime.close();
  });

  it("trusts a noop for a resource with no read instead of reading during drift detection", async () => {
    const ReadlessResource = resource({
      type: "test/durable/readless",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        update: async () => undefined,
        delete: async () => undefined,
      });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new ReadlessResource("readless")],
      "readless-drift",
      { driftDetection: true, emit: (event) => void events.push(event) },
    );

    await runtime.run("deploy-1");
    events.length = 0;
    await runtime.run("deploy-2");

    // With nothing to read, the drift read would only replay persisted output
    // through read skip/success lifecycle events a plan never emits.
    expect(
      events.filter(
        (event) =>
          event.event === "reconciler.operation.lifecycle" &&
          event.operation === "read",
      ),
    ).toEqual([]);
    expect(
      events.find((event) => event.event === "reconciler.deploy.decision"),
    ).toMatchObject({ resourceId: "readless", decision: "noop" });
    runtime.close();
  });

  it("reads the remote during a dry run rather than reporting false drift", async () => {
    const remote = { name: "expected" };
    const read = vi.fn(async () => remote);
    const DryRunDriftResource = resource({
      type: "test/durable/dry-run-drift",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        read,
        update: async () => undefined,
        delete: async () => undefined,
      });
    const events: ReconcilerEvent[] = [];
    const options = {
      driftDetection: true,
      dryRun: false,
      emit: (event: ReconcilerEvent) => void events.push(event),
    };
    const runtime = createRuntime(
      [new DryRunDriftResource("steady", { config: { name: "expected" } })],
      "dry-run-drift",
      options,
    );

    await runtime.run("deploy-1");
    const readsAfterDeploy = read.mock.calls.length;

    options.dryRun = true;
    events.length = 0;
    await runtime.run("dry-run");

    // Suppressing the drift read under dryRun would leave decideAction
    // diffing an empty read against the desired params, which reports every
    // param as drift; skipping it entirely would make a dry run unable to
    // report the drift it exists to report.
    expect(read.mock.calls.length).toBeGreaterThan(readsAfterDeploy);
    expect(
      events.filter((event) => event.event === "reconciler.drift.detected"),
    ).toEqual([]);
    expect(
      events.find((event) => event.event === "reconciler.deploy.decision"),
    ).toMatchObject({ resourceId: "steady", decision: "noop" });
    runtime.close();
  });
});
