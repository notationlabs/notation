import * as v from "valibot";
import {
  resource,
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
  type BaseResource,
  type ResourceType,
} from "./resources";
import type { ReconcilerEvent } from "../../src/events";
import type { createRuntime } from "./deployment-runtime";

/**
 * A bus, a rule on it and a function, whose names deploy generates, and a
 * permission on the rule, whose name comes from config. A bus or a rule
 * can't change its `path`, and a rule or a permission can't change its
 * parent. The provider refuses to delete a bus that a rule names as its
 * parent, as AWS does. Each call is recorded with a label for the name,
 * such as `bus#2` for the second bus.
 */
export function defineNamedWorld() {
  const calls: string[] = [];
  const live = new Map<string, Record<string, unknown>>();
  const labels = new Map<string, string>();
  const control: {
    beforeCreate?: (params: any) => Promise<void>;
    failCreate?: (params: any) => Error | undefined;
    failRead?: () => Error | undefined;
    failUpdate?: (params: any) => Error | undefined;
    beforeDelete?: (label: string) => Promise<void>;
    failDelete?: (label: string) => Error | undefined;
  } = {};
  const label = (name: string) => {
    const known = labels.get(name);
    if (known) return known;
    const base = name.match(/^shop--prod--(.+)-[0-9a-f]{8}$/)?.[1];
    const next = base
      ? `${base}#${[...labels.values()].filter((l) => l.startsWith(`${base}#`)).length + 1}`
      : name;
    labels.set(name, next);
    return next;
  };
  const operations = (blocks: boolean) => ({
    create: async (params: any) => {
      await control.beforeCreate?.(params);
      const error = control.failCreate?.(params);
      if (error) throw error;
      if (live.has(params.name)) {
        throw new ResourceAlreadyExistsError(`${params.name} exists`);
      }
      if (params.parent && !live.has(params.parent)) {
        throw new Error(`${label(params.parent)} does not exist`);
      }
      live.set(params.name, { ...params, blocks });
      calls.push(`create ${label(params.name)}`);
    },
    read: async (key: any) => {
      const error = control.failRead?.();
      if (error) throw error;
      const found = live.get(key.name);
      if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
      const { blocks: _, ...params } = found;
      return params;
    },
    update: async (_key: any, _patch: any, params: any) => {
      const error = control.failUpdate?.(params);
      if (error) throw error;
      live.set(params.name, { ...params, blocks });
      calls.push(`update ${label(params.name)}`);
    },
    delete: async (key: any) => {
      await control.beforeDelete?.(label(key.name));
      const error = control.failDelete?.(label(key.name));
      if (error) throw error;
      const users = [...live.values()].filter(
        (user) => user.blocks && user.parent === key.name,
      );
      if (users.length > 0) {
        throw new Error(`${label(key.name)} is in use`);
      }
      live.delete(key.name);
      calls.push(`delete ${label(key.name)}`);
    },
  });
  const name = (generated: boolean) => ({
    presence: "required",
    propertyType: "param",
    primaryKey: true,
    value: v.string(),
    ...(generated ? { physicalName: { maxLength: 64 } } : {}),
  });
  const path = {
    presence: "optional",
    propertyType: "param",
    immutable: true,
    value: v.string(),
  };
  // Cast: a resource declared without API types constrains every schema
  // key to be a key of an `any` API schema, which no named key satisfies.
  const Bus = resource({
    type: "test/durable/named-bus",
    deletes: false,
    provider: "test",
  })
    .defineSchema({ name: name(true), path } as any)
    .defineOperations(operations(false) as any);
  const defineChild = (
    type: ResourceType,
    opts: {
      generated: boolean;
      immutableParent: boolean;
      blocksDeleteOf?: ResourceType[];
    },
  ) =>
    resource({
      type,
      deletes: false,
      provider: "test",
      blocksDeleteOf: opts.blocksDeleteOf,
    })
      .defineSchema({
        name: name(opts.generated),
        path,
        parent: {
          presence: "required",
          propertyType: "param",
          immutable: opts.immutableParent,
          value: v.string(),
        },
      } as any)
      .defineOperations(operations(Boolean(opts.blocksDeleteOf)) as any)
      .requireDependencies<{ parent: BaseResource }>()
      .deriveParams(({ deps }) => ({
        parent: (deps.parent.output as any).name,
      }));
  // The rule lists the bus in blocksDeleteOf, as on AWS. A create-first
  // replace of the bus doesn't use it.
  const Rule = defineChild("test/durable/named-rule", {
    generated: true,
    immutableParent: true,
    blocksDeleteOf: [Bus.type],
  });
  const Permission = defineChild("test/durable/named-permission", {
    generated: false,
    immutableParent: true,
  });
  const Fn = defineChild("test/durable/named-fn", {
    generated: true,
    immutableParent: false,
  });
  // The bus class after it has lost its physicalName param. Its name
  // comes from config, so a replace of it deletes first.
  const PlainBus = resource({
    type: Bus.type,
    deletes: false,
    provider: "test",
  })
    .defineSchema({ name: name(false), path } as any)
    .defineOperations(operations(false) as any);
  return { calls, live, label, control, Bus, PlainBus, Rule, Permission, Fn };
}

export type NamedWorld = ReturnType<typeof defineNamedWorld>;

export function declareBus(world: NamedWorld, busPath: string) {
  const bus = new world.Bus("bus", { config: { path: busPath } as any });
  const fn = new world.Fn("fn", {
    config: {} as any,
    dependencies: { parent: bus },
  });
  return [bus, fn];
}

export function declareAll(world: NamedWorld, busPath: string) {
  const [bus, fn] = declareBus(world, busPath);
  const rule = new world.Rule("rule", {
    config: {} as any,
    dependencies: { parent: bus! },
  });
  const permission = new world.Permission("permission", {
    config: { name: "permission" } as any,
    dependencies: { parent: rule },
  });
  return [bus!, rule, permission, fn!];
}

export const replaceDecisions = (events: ReconcilerEvent[]) =>
  Object.fromEntries(
    events
      .filter(
        (event) =>
          event.event === "reconciler.deploy.decision" &&
          event.decision === "replace",
      )
      .map((event: any) => [event.resourceId, event.replaceOrder]),
  );

export const retiredNames = async (
  runtime: ReturnType<typeof createRuntime>,
  world: NamedWorld,
  id: string,
) =>
  ((await runtime.state.get(id))?.retired ?? []).map((instance) =>
    world.label(instance.params.name as string),
  );
