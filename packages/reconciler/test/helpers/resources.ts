import {
  resource as defineResource,
  credentialSourceResource as defineSource,
} from "@notation/resource";

export * from "@notation/resource";

// The graph fixtures specify their complete IDs, including cases where
// different classes deliberately use the same ID to exercise type changes.
function fixtureIds<T extends (...args: any[]) => any>(define: T): T {
  return ((meta) => {
    const builder = define(meta);
    return {
      defineSchema(schema: unknown) {
        const operations = builder.defineSchema(schema);
        return {
          defineOperations(options: unknown) {
            const Class = operations.defineOperations(options);
            Class.resourceId = (id: string) => id;
            return Class;
          },
        };
      },
    };
  }) as T;
}

export const resource = fixtureIds(defineResource);
export const credentialSourceResource = fixtureIds(defineSource);
