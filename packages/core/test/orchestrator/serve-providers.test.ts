import { resource } from "@notation/resource";
import {
  providerSession,
  type ProviderRequest,
} from "src/orchestrator/serve-providers";
import * as v from "valibot";
import { expect, it } from "vitest";

const Host = resource<{
  Key: { Name: string };
  CreateParams: { Name: string; Rooms?: string[] };
  UpdateParams: { Rooms?: string[] };
  ReadResult: { Name: string; Rooms?: string[] };
}>({ type: "test/host/Host", provider: "test" })
  .defineSchema({
    Name: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.string(),
    },
    Rooms: {
      propertyType: "param",
      presence: "optional",
      value: v.array(v.string()),
    },
  })
  .defineOperations({
    create: async () => {},
    update: async () => {},
    delete: async () => {},
    rejectChange: (previous, desired) =>
      previous.Rooms && !desired?.Rooms ? "This deletes the rooms" : undefined,
  });

const host = new Host("host", { config: { Name: "host" } });
const change = {
  op: "change",
  previous: {
    id: "host",
    type: "test/host/Host",
    provider: "test",
    group: null,
    config: { Name: "host" },
    params: { Name: "host", Rooms: ["a"] },
    output: { Name: "host", Rooms: ["a"] },
    dependsOn: [],
    lastOperation: "create",
    lastOperationAt: "2026-01-01T00:00:00.000Z",
  },
  params: { Name: "host" },
  requested: false,
  override: false,
  partial: true,
  drift: false,
};
const session = () =>
  providerSession([host as never], { app: "shop", stage: "prod" }, "plan");

it("checks a change of a cycle's placeholder in a plan, which has all its params", async () => {
  await expect(
    session()({ ...change, mayKeep: true } as unknown as ProviderRequest),
  ).rejects.toThrow("This deletes the rooms");
});

it("doesn't check it in the first pass of a deploy, which leaves out params", async () => {
  await expect(
    session()({ ...change, mayKeep: false } as unknown as ProviderRequest),
  ).resolves.toMatchObject({ decision: "update" });
});
