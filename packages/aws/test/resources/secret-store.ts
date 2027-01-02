import * as v from "valibot";
import { resource } from "@notation/resource";

/** Stands in for a resource that stores a secret, such as a parameter. */
export function secretStore() {
  const received: string[] = [];
  const Store = resource<{
    Key: { Name: string };
    CreateParams: { Name: string; Value: string };
    UpdateParams: { Value: string };
    ReadResult: {};
  }>({ type: "test/app/Store", provider: "test", deletes: false })
    .defineSchema({
      Name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: v.string(),
      },
      Value: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async ({ Value }) => void received.push(Value),
      update: async (_key, _patch, { Value }) => void received.push(Value),
      delete: async () => {},
    });
  return { Store, received };
}
