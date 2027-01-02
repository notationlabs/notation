import type * as Resource from "@notation/resource";
import * as v from "valibot";

type Params = {
  name: string;
  Size?: number;
  Secret?: string;
  Env?: Record<string, string>;
  Pin?: string;
  Mode?: string;
  Peers?: string[];
};

/**
 * A fake cloud with a class that has each kind of sensitive field. Every
 * sensitive value starts with `private-`, so a test can search for it.
 *
 * It takes `@notation/resource` as an argument, because the last release also
 * ran it, to write the records in `upgrade/records/sensitive-0.45.0.json`.
 */
export function sensitiveCloud(R: typeof Resource) {
  const live = new Map<string, Params>();
  const calls: unknown[][] = [];
  const hooks: {
    afterCreate?: () => void;
    afterUpdate?: () => void;
    beforeRead?: () => void;
    hidesToken?: boolean;
    /** The params that a read leaves out, as a provider does with a password. */
    hides?: (keyof Params)[];
  } = {};
  const text = { presence: "optional", value: v.string() } as const;

  const define = (type: `${string}/${string}/${string}`, hasFind: boolean) =>
    R.resource<{
      Key: { name: string };
      CreateParams: Params;
      UpdateParams: Omit<Params, "name">;
      ReadResult: Params & { Token?: string };
    }>({ type, deletes: false, provider: "test" })
      .defineSchema({
        name: {
          propertyType: "param",
          primaryKey: true,
          immutable: true,
          presence: "required",
          value: v.string(),
        },
        Size: {
          propertyType: "param",
          presence: "optional",
          value: v.number(),
        },
        Secret: { propertyType: "param", sensitive: true, ...text },
        Env: {
          propertyType: "param",
          presence: "optional",
          value: v.record(v.string(), v.string()),
          sensitive: { path: ["*"] },
        },
        Pin: {
          propertyType: "param",
          sensitive: true,
          immutable: true,
          ...text,
        },
        Mode: {
          propertyType: "param",
          sensitive: true,
          default: "private-default",
          ...text,
        },
        Peers: {
          propertyType: "param",
          presence: "optional",
          value: v.array(v.string()),
          collect: (items: string[][]) => items.flat(),
        },
        Token: { propertyType: "computed", sensitive: true, ...text },
      } as const)
      .defineOperations({
        create: async (params) => {
          calls.push(["create", params]);
          live.set(params.name, { ...params });
          hooks.afterCreate?.();
        },
        ...(hasFind && {
          find: async ({ name, Secret }: Params) => {
            calls.push(["find", name]);
            const found = live.get(name);
            if (!found || found.Secret !== Secret) {
              throw new R.ResourceNotFoundError(`No ${name}`);
            }
            return { name } as never;
          },
        }),
        read: async ({ name }) => {
          hooks.beforeRead?.();
          const found = live.get(name);
          if (!found) throw new R.ResourceNotFoundError(`No ${name}`);
          const result = {
            ...found,
            Mode: found.Mode ?? "private-default",
            ...(hooks.hidesToken ? {} : { Token: `private-token-${name}` }),
          };
          for (const field of hooks.hides ?? []) delete result[field];
          return result;
        },
        update: async ({ name }, patch, params, state) => {
          calls.push(["update", name, patch, state]);
          live.set(name, { ...params });
          hooks.afterUpdate?.();
        },
        delete: async ({ name }, state) => {
          calls.push(["delete", name, state]);
          live.delete(name);
        },
      });

  const Item = define("test/sensitive/item", false);
  const FoundItem = define("test/sensitive/found", true);
  return {
    Item,
    FoundItem,
    live,
    hooks,
    /** The calls since the last time, without the reads. */
    takeCalls: () => calls.splice(0),
  };
}

/** What the last release deployed for `upgrade/records/sensitive-0.45.0.json`. */
export function declareRecorded(
  { Item }: ReturnType<typeof sensitiveCloud>,
  change: Partial<Params> = {},
) {
  const producer = new Item("producer", { config: { name: "producer" } });
  return [
    new Item("app", {
      config: {
        name: "app",
        Size: 1,
        Secret: "private-secret",
        Env: { KEY: "private-key", MODE: "private-mode" },
        Pin: "private-pin",
        ...change,
      },
    }),
    producer,
    new Item("reader", {
      config: { name: "reader", Secret: producer.outputRef("Token") as never },
    }),
  ];
}
