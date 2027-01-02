# Resource SDK

`@notation/resource` provides the type-safe builder API, schema contract, lifecycle operations, dependency wiring, and error classes used to author custom infrastructure resources. See [Resources](../authoring/resources.md) for a step-by-step authoring walkthrough.

## Resource builder

Define a resource class in three chained calls starting from `defineResource<ApiSchema>(meta)` (also exported as `resource`).

### `defineResource`

`defineResource` returns a `ResourceBuilder` whose `.defineSchema(schema)` and `.defineOperations(opts)` calls produce an instantiable `ResourceClass`:

```ts [@notation/resource]
export function defineResource<ApiSchema extends DefineResourceApiSchema>(
  meta: DefineResourceMeta,
): ResourceBuilder<ApiSchema>;

export const resource = defineResource;

export type DefineResourceApiSchema = {
  Key: any;
  CreateParams: any;
  UpdateParams: any;
  ReadResult: any;
};
```

Calling `defineResource(meta)` without `<ApiSchema>` skips compile-time checks against an external SDK type. Pass `as const` when passing a standalone schema variable to `.defineSchema(schema)` so TypeScript preserves literal modifier flags.

### `isResourceClass`

`isResourceClass(value)` narrows an unknown value to `ResourceClass<any, any, any>` across installed package copies by checking that `value` is a function with string `type` and `provider` properties:

```ts [@notation/resource]
export function isResourceClass(
  value: unknown,
): value is ResourceClass<any, any, any>;
```

## Resource metadata

`DefineResourceMeta` sets the resource identity, package resolution path, and reconciler ordering flags:

```ts [@notation/resource]
export type ResourceType = `${string}/${string}/${string}`;

export type DefineResourceMeta<Params = any> = {
  type: ResourceType;
  provider: string;
  deletes: string | false | ((deleted: Params) => string | false);
  readLag?: number | ((field: string) => number);
  blocksDeleteOf?: ResourceType[];
  deleteTakesDependents?: boolean;
  replaceCreatesFirst?: boolean;
  readLagsCreate?: boolean;
};
```

Each metadata field controls a specific reconciler behaviour:

| Property | Description |
| :--- | :--- |
| `type` | Unique three-segment identifier such as `"acme/webhooks/WebhookEndpoint"` |
| `provider` | Package or subpath specifier exporting the resource class |
| `deletes` | The name of the data that a delete loses, such as `"messages"`, or `false`. Pass a function if it depends on the params of the copy that gets deleted |
| `readLag` | How many seconds after an update `read` can still return the old values. `plan` and `deploy` ignore an old value for that time, instead of reporting drift. Pass a function if it differs by field |
| `blocksDeleteOf` | Dependency types this resource must delete before and recreate after during delete-first replacement |
| `deleteTakesDependents` | Passes `{ dependents }` as the fourth argument to `delete` |
| `replaceCreatesFirst` | Allows create-first when a parameter forces replacement. Set this only if that change yields a distinct key. See [Physical names](./physical-names.md). |
| `readLagsCreate` | Retries `ResourceNotFoundError` from post-create `read` calls for eventually consistent providers |

`provider` must never be a relative path so orphan cleanup can load the class after removal from code. `blocksDeleteOf` defaults to `[]`, and all three boolean flags default to `false`. With `readLagsCreate`, deploy repeats the read every 2 seconds while the provider reports the resource as not found, up to 30 reads by default (about a minute).

## Schema definition

`.defineSchema(schema)` maps each property name to a `SchemaItem<T>` with a `propertyType` role, a Standard Schema validator, and optional modifiers.

### `SchemaFromApi`

When `<ApiSchema>` is provided to `defineResource<ApiSchema>(meta)`, `SchemaFromApi` validates your schema against `Key`, `CreateParams`, `UpdateParams` (defaulting to `CreateParams`), and `ReadResult` (defaulting to `{}`):

```ts [@notation/resource]
export type SchemaFromApi<
  ApiCompoundKey,
  ApiCreateParams,
  ApiUpdateParams,
  ApiReadResult,
> = {
  [K in keyof ApiCompoundKey]: SchemaItem<ApiCompoundKey[K]> &
    ({ primaryKey: true } | { secondaryKey: true });
} & {
  [K in keyof OmitOptional<Omit<ApiCreateParams, keyof ApiCompoundKey>>]:
    SchemaItem<ApiCreateParams[K]> & {
      propertyType: "param";
      presence: "required";
    };
} & {
  [K in keyof PickOptional<Omit<ApiCreateParams, keyof ApiCompoundKey>>]:
    SchemaItem<ApiCreateParams[K]> & {
      propertyType: "param";
      presence: "optional";
    };
} & {
  [K in keyof Omit<ApiCreateParams, keyof ApiUpdateParams>]: SchemaItem<
    ApiCreateParams[K]
  > & {
    propertyType: "param";
    immutable: true;
  };
} & {
  [K in keyof Omit<ApiReadResult, keyof ApiCreateParams | keyof ApiCompoundKey>]:
    SchemaItem<ApiReadResult[K]> & {
      propertyType: "computed";
    };
};
```

`SchemaFromApi` enforces four compile-time invariants:

- **Compound keys** – Keys in `Key` must declare `primaryKey: true` or `secondaryKey: true` (a key in `Key` absent from `CreateParams` uses `propertyType: "computed"` with `primaryKey: true`).
- **Presence parity** – Keys in `CreateParams` outside `Key` must match optionality with `presence: "required"` or `presence: "optional"`.
- **Immutability** – Keys in `CreateParams` absent from `UpdateParams` must set `immutable: true`.
- **Computed outputs** – Keys in `ReadResult` outside `CreateParams | Key` must use `propertyType: "computed"`.

### Property roles

Every `SchemaItem<T>` specifies one of three `propertyType` roles:

| Role | Description |
| :--- | :--- |
| `"param"` | Configuration input supplied via `config`, `deriveParams`, or `contribute` |
| `"computed"` | Remote output returned by `create` or `read` |
| `"credential"` | Secret returned by `create` or `rotate` and read via `.credentials` |

Both `"param"` and `"computed"` items require `presence: "required" | "optional"`. A `"computed"` field is returned by `create` when `primaryKey: true` and by `read` otherwise; `"credential"` fields stay in memory and are passed to dependents via `resource.credentials.<name>`.

### Schema validation

Each item's `value` field takes a `StandardSchemaV1<T, T>` validator whose input and output types both equal `T`:

```ts [@notation/resource]
export type SchemaItem<T = any> = {
  value: StandardSchemaV1<T, T>;
  sensitive?: true | SensitivePath | readonly SensitivePath[];
  hidden?: true;
  volatile?: true;
} & (
  | {
      propertyType: "param";
      presence: "required" | "optional";
      immutable?: true;
      primaryKey?: true;
      secondaryKey?: true;
      rejectReplace?: (previous: T, desired: T) => string;
      default?: T;
      collect?(items: CollectItem<T>[], context: CollectContext): T;
      physicalName?: PhysicalNameRule;
    }
  | {
      propertyType: "computed";
      presence: "required" | "optional";
      primaryKey?: true;
      immutable?: true;
    }
  | {
      propertyType: "credential";
    }
);
```

Because Notation preserves original values rather than validator outputs, transforming validators or defaults inside a validator do not compile. Compute default values in `deriveParams` instead. The `default` modifier is different: when a param is unset, diffing takes the `default` value as the remote value, and never fills the params that operations receive (see [`default` and `null`](#schema-modifiers-default-and-null)). Instances can also supply per-field `checks?: { [K in keyof C]?: StandardSchemaV1 }` in constructor options to validate inputs at declaration, `plan`, and `deploy` without affecting drift reads.

## Schema modifiers

Modifiers refine how Notation keys, diffs, persists, names, validates, and protects individual schema items:

| Modifier | Description |
| :--- | :--- |
| `presence` | Marks `"param"` or `"computed"` items `"required"` or `"optional"` |
| `immutable` | Forces replacement on `"param"` changes instead of `update`. On a `"computed"` output, declares that only a replace changes it, so `~state` can read it |
| `primaryKey` | Includes a `"param"` or `"computed"` property in `CompoundKey` |
| `secondaryKey` | Includes an additional `"param"` in `CompoundKey` |
| `physicalName` | Generates a scoped name and omits the param from `ConfigParams` |
| `collect` | Makes a `"param"` optional in `config` and enables `contribute()` |
| `rejectReplace` | Fails `plan` and `deploy` with a returned message if a param change forces replacement |
| `default` | Compares an unset `"param"` as this value in plan and drift detection |
| `hidden` | Excludes a field from state records and diffing while still passing it to `create` and `update` |
| `sensitive` | Keeps the value, or the parts at a path, out of state, logs, plans and errors (see [`sensitive`](#schema-modifiers-sensitive)) |
| `volatile` | Persists a field in state records while excluding it from param diffing |

Missing required `"param"` fields fail validation before `plan` and `deploy`, while missing required `"computed"` outputs after `read` or `create` throw `SchemaStructureError`. Changing any `primaryKey` or `secondaryKey` param forces replacement; a `"computed"` `primaryKey` must be returned by `create` and triggers `find` during takeover or recovery. A `"computed"` output that is `immutable` or `primaryKey` must not change in an update. Deploy compares it with the recorded value after each update, records the new value when it differs, and then fails with a `SchemaStructureError` that names the output. Properties with `propertyType: "credential"` are always treated as `sensitive`. A credential can only be placed, in config or a contribution, in a param that an update can change. `plan` and `deploy` fail for one in an `immutable`, `primaryKey` or `secondaryKey` param, or in any param of a resource without `update`.

### `default` and `null`

Diffing treats `undefined` and `null` differently:

| Value | In params or state | In a `read` result |
| :--- | :--- | :--- |
| `undefined`, or no key | Not managed: not compared | Not read: not compared |
| `null` | Known to be unset: compared | Known to be unset: compared |

`null` survives the JSON round trip into state, so a param recorded as `null` compares equal to `null` in the next deploy. A `read` should return `null` for a field that the remote has unset, and `update` should treat `null` in `patch` as a request to unset the field.

A `"param"` item can declare `default` (`T`, which can be `null` when the validator accepts it). Plan and drift detection fill the default into the desired params and the state params wherever they leave the param unset, and then diff. They never fill a `read` result, because a key missing from a read means the read did not observe it. Params without `default` keep the rules in the table above.

For example, a log group's retention is unset in AWS when its events never expire:

```ts
retentionInDays: {
  propertyType: "param",
  presence: "optional",
  value: v.nullable(v.picklist(values.retentionInDays)),
  default: null, // unset in config means "never expire"
},
```

```ts
read: async (key) => ({
  logGroupName: key.logGroupName,
  retentionInDays: logGroup.retentionInDays ?? null,
}),
```

With config `retentionInDays: 30` and no retention in AWS, the read returns `null`, so drift plans an update with `patch` `{ retentionInDays: 30 }`. With no `retentionInDays` in config and a retention of 30 in AWS, drift compares `null` with 30 and plans an update with `patch` `{ retentionInDays: null }`. The default reaches `update` only in `patch`: `params.retentionInDays` stays `undefined`.

`withDefaults(schema, values)` fills the defaults in the same way for a provider or an engine that plans a resource itself. It returns a copy of `values` in which each `"param"` that is `undefined` or missing holds its schema item's `default`. It leaves an item without `default` as it is:

```ts [@notation/resource]
export function withDefaults(
  schema: Schema,
  values: Record<string, unknown>,
): Record<string, unknown>;
```

For the log group above, `withDefaults(schema, { logGroupName: "/aws/lambda/app" })` returns `{ logGroupName: "/aws/lambda/app", retentionInDays: null }`.

### `sensitive`

`true` protects the whole value. To show the rest of an object or a list, give the path of the secret part. A `*` matches each key or index, and `except` lists keys at the end of the path that stay visible:

```ts [@notation/resource]
export type SensitivePath = {
  path: readonly string[];
  except?: readonly string[];
};
```

For example, this field shows the name of each variable, but not its value:

```ts
Environment: {
  propertyType: "param",
  presence: "optional",
  value: v.object({ Variables: v.record(v.string(), v.string()) }),
  sensitive: { path: ["Variables", "*"] },
},
```

State, workflow logs and events have a [salted hash](../core/state.md#secret-values) in place of the value. Plans and errors hide it. `create` and `update` receive the value from the code in `params`. A value that is only in state is lost, so the operations receive this instead:

| Argument | A sensitive value that isn't in the code |
| :--- | :--- |
| `state` of `update`, `delete` and `rotate` | `undefined` |
| `params` of `read` | An object `{ $sensitive: string }` |
| `params` of `find` | An error when the operation reads it, because a lookup without the value could miss the resource |
| The previous params of `rejectChange` and `rejectReplace` | An object that prints as `<hidden>` |
| The params of `deletes` | The same object, for every sensitive value |

`publicUrls` can't use a sensitive value. A `primaryKey` or `secondaryKey` stays in state even if it is `sensitive`, because Notation needs it to find the resource.

### `physicalName`

Valid on `"param"` (`PhysicalNameRule`). Marks the param as an engine-generated scoped name (`<app>--<stage>--<base>-<instance><ending>`) and omits it from `ConfigParams`:

```ts [@notation/resource]
export type PhysicalNameRule = {
  maxLength: number;
  ending?: (params: Record<string, unknown>) => string;
  base?: (resourceId: string) => string;
};
```

Resources with a `physicalName` param replace create-first with a new instance suffix, and dependents reference the name via `resource.outputRef("<param>")`. Setting a `physicalName` field in untyped `config` or `deriveParams` fails validation (see [Physical Names Reference](./physical-names.md)).

### `collect`

Valid on `"param"` (`(items: CollectItem<T>[], context: CollectContext) => T`). Makes the param optional in `config` (even when `presence: "required"`) and enables `resource.contribute(values)` during infra evaluation:

```ts [@notation/resource]
export type CollectContext = {
  resourceId: string;
  param: string;
  contributors: (() => string)[];
};

export function mergeContributions<T>(
  items: DeepPartial<T>[],
  context: CollectContext,
): T;
```

Notation puts `config[key]` first when set, sorts contributed items deterministically, resolves known refs, and invokes `collect(items, context)` only when at least one item exists. Use `mergeContributions` to recursively merge plain-object maps and raise `ContributionConflictError` on conflicting leaf paths.

## Durability rules

All params, read results, and state records must be serialisable as `DurableValue`:

```ts [@notation/resource]
export type DurableValue =
  | null
  | boolean
  | number
  | string
  | undefined
  | bigint
  | Date
  | Error
  | readonly DurableValue[]
  | ReadonlyMap<DurableValue, DurableValue>
  | ReadonlySet<DurableValue>
  | DurableObject;

export type DurableObject = { [key: string]: DurableValue };
```

`ResolveSchema<S>` wraps each validator output type in `Durable<T>`. Primitives, `Date`, `Error`, arrays, tuples, `Map`, `Set`, plain objects, and interfaces remain intact, whereas `Function` and class instances with methods (such as `Buffer`) evaluate to `never` so non-serialisable values fail at compile time.

## Resource groups

Extend `ResourceGroup<C>` from `@notation/resource` to organise related resources or nested groups under a single logical construct:

```ts [@notation/resource]
export type ResourceGroupId = { type: string; id: string };

export type ResourceGroupRef = ResourceGroupId & {
  parents: ResourceGroupId[];
};

export abstract class ResourceGroup<
  C extends Record<string, any> = Record<string, any>,
> {
  readonly type: string;
  readonly id: string;
  readonly config: C;
  readonly resources: BaseResource[];
  readonly groups: ResourceGroup[];
  constructor(type: string, id: string, config?: C);
  get parent(): ResourceGroupRef | null;
  get ref(): ResourceGroupRef;
  add<T extends BaseResource | ResourceGroup>(member: T): T;
  addOnce<T extends new (id: string, ...args: any[]) => BaseResource>(
    ResourceClass: T,
    id: string,
    ...args: T extends new (id: string, ...args: infer A) => any ? A : never
  ): InstanceType<T>;
}
```

Every `(type, id)` pair must be unique within the active deployment graph.

### Properties

| Property | Description |
| :--- | :--- |
| `type` | Group type identifier |
| `id` | Deployment-unique group identifier |
| `config` | Constructor config object |
| `resources` | Direct child resources registered in this group |
| `groups` | Direct child groups registered in this group |
| `parent` | Immediate parent `ResourceGroupRef` or `null` for a top-level group |
| `ref` | `ResourceGroupRef` containing `{ type, id, parents }` |

`config` defaults to `{}`. `ref.parents` is ordered from the outermost ancestor down to the immediate parent.

### Methods

- **`add(member)`** – Attaches a `BaseResource` or child `ResourceGroup` to this group and registers it in the active graph if not already present. Throws if the resource or group already belongs to a group, or if adding the group creates a cycle.
- **`addOnce(ResourceClass, id, ...args)`** – Returns an existing resource in `this.resources` matching `id` (throwing if its constructor differs from `ResourceClass`), or constructs and adds a new instance.

## Dependencies

Resources declare intrinsic parameter derivation inside `.defineOperations(...)` and typed dependency derivation on the resulting `ResourceClass`.

### Operation `deriveParams`

Pass `deriveParams({ config })` to `.defineOperations(...)` to compute intrinsic params from `config` alone:

```ts [@notation/resource]
deriveParams?: (opts: {
  config: Partial<T["params"]>;
}) => IntrinsicParams | Promise<IntrinsicParams>;
```

Keys in `IntrinsicParams` are automatically omitted from `ConfigParams`.

### `requireDependencies`

Call `.requireDependencies<Dependencies>()` on a `ResourceClass` returned by `.defineOperations(...)` to declare typed constructor `dependencies` and chain a dependency-aware `.deriveParams(...)`:

```ts [@notation/resource]
requireDependencies: <
  Dependencies extends Record<string, BaseResource | void>,
>() => ResourceDependenciesBuilder<T, IntrinsicParams, Dependencies, Operations>;
```

### Dependency `deriveParams`

`.deriveParams(fn)` on `ResourceDependenciesBuilder` receives `{ id, config, deps }` and returns `DepAwareParams` (which merges on top of any operation-level `deriveParams` result and omits its keys from `ConfigParams`):

```ts [@notation/resource]
deriveParams: <DepAwareParams extends Partial<T["params"]>>(
  deriveParams: (opts: {
    id: string;
    config: T["params"];
    deps: ResolvedDependencies<Dependencies>;
  }) => DepAwareParams | Promise<DepAwareParams>,
) => ResourceClass<
  T,
  Dependencies,
  ConfigParams<T, keyof IntrinsicParams | keyof DepAwareParams>,
  {},
  Operations
>;
```

During `plan`, reading an unresolved ref or missing dependency output inside `deriveParams` marks all params not directly set in `config` as unknown until apply. Reading a `physicalName` field or credential inside `config` throws in both `plan` and `deploy`.

### `ResolvedDependencies`

`ResolvedDependencies<D>` maps each dependency `R` through `ResolvedDependency<R>`, distributing over unions so optional dependencies retain resolved `config` fields and omit private members:

```ts [@notation/resource]
export type ResolvedDependencies<D> = {
  [K in keyof D]: ResolvedDependency<D[K]>;
};

export type ResolvedDependency<R> = R extends {
  deriveParams(opts: { config: infer C }): unknown;
}
  ? Omit<R, "config"> & { readonly config: C }
  : R;
```

Use `ResolvedDependency<MyResourceInstance>` when typing standalone helper functions that accept `deps.<name>`. Dependency views passed at runtime delegate `outputRef()`, `credentials`, and `~state` to the real resource, though strict `===` identity checks and private fields differ.

## Lifecycle operations

`.defineOperations(opts)` implements required and optional lifecycle handlers along with change guards. Several handlers accept an optional `ResourceOperationContext` (`Readonly<DurableObject>`), which receives `callbackContext` from a previous `ResourceOperationPendingError`.

TypeScript infers which of `find`, `read`, and `update` the options supply. Those methods remain callable after `.requireDependencies().deriveParams()` and inside `stateless()` drivers. If the options type leaves a method optional, the instance does too.

Handlers of different resources run at the same time, unless one resource depends on the other. A handler that reads an object which other resources also write, and then writes it back, must wait for their handlers itself (see [Operations that run at once](../authoring/resources.md#operations-that-run-at-once)).

### `create`

Required. Provisions the remote resource and returns `CreateResult<S>` (any computed `primaryKey` fields and all `"credential"` properties, or `void` when neither exists):

```ts [@notation/resource]
create: (
  params: T["params"],
  context?: ResourceOperationContext,
) => Promise<T["created"]> | CreateConversation<T["created"]>;
```

A `create` that needs a value from a person is an async generator, which returns a `CreateConversation` (see [Creates that ask a person](../authoring/resources.md#creates-that-ask-a-person)).

Throw `ResourceAlreadyExistsError` when a colliding resource already exists at the provider, or `ResourceCreationUnknownError` when creation may have succeeded (such as after a request timeout).

### `read`

Optional. Observes the current remote resource state for drift detection, takeover, and recovery:

```ts [@notation/resource]
read?: (
  key: T["compoundKey"],
  context?: ResourceOperationContext,
  params?: T["params"],
) => Promise<T["result"]>;
```

Throw `ResourceNotFoundError` when the resource does not exist. Resources without `read` cannot detect drift or be adopted on takeover.

### `update`

Optional. Applies in-place changes to mutable params:

```ts [@notation/resource]
update?: (
  key: T["compoundKey"],
  patch: T["params"],
  params: T["params"],
  state: T["state"],
  context?: ResourceOperationContext,
  recorded?: Partial<T["params"]>,
) => Promise<void>;
```

`patch` holds changed comparable params, `params` holds all desired params, and `state` holds the prior state record. Referenced credentials appear in `patch` and `params` only when their version changed relative to `state` (and are `undefined` otherwise), so omit `undefined` credential fields before sending full payloads. `patch` can also have a param with the value `undefined` that the resource never had, because deploy sends every param that an update can change when it does not know what an earlier update did. So `update` must accept `undefined` for any optional param, also one that the provider refuses for this resource. Omitting `update` turns any comparable param change into a replacement.

`recorded` holds the params of the last create or update of this resource that finished. Use it to tell a setting that your code had from one that someone else made, because `state` can have both. For example, an update that replaces the whole object can keep a live setting that isn't in `recorded`. After a failed update, a setting that is in `patch` and not in `recorded` can also come from that update.

A param that takes a credential or has a sensitive part is `undefined` in `recorded`. Use `"Password" in recorded` to see if your code had it. A `hidden` param is never in `recorded`. The whole argument is `undefined` if deploy doesn't know the params. This is the case after deploy took over an existing resource, until an update has finished, and for a resource that the Blood engine runs.

### `delete`

Required. Deletes the remote resource and succeeds cleanly if it is already absent:

```ts [@notation/resource]
export type ResourceDeletion = {
  dependents: readonly {
    id: string;
    type: string;
    params: Readonly<Record<string, unknown>>;
  }[];
};

delete: (
  key: T["compoundKey"],
  state: T["state"],
  context?: ResourceOperationContext,
  deletion?: ResourceDeletion,
) => Promise<void>;
```

`deletion` is populated only when `DefineResourceMeta.deleteTakesDependents` is `true`.

### `find`

Optional. Looks up an existing resource by unique attributes in `params` and returns its computed `primaryKey` when the provider assigns the key:

```ts [@notation/resource]
find?: (params: T["params"]) => Promise<T["primaryKey"] & {}>;
```

Throw `ResourceNotFoundError` when no resource matches, and throw an error listing matching candidates if the provider permits duplicates.

### `rotate`

Optional. Map of rotation functions keyed by `"credential"` property name:

```ts [@notation/resource]
export type RotateOperations<T extends ResourceTypes> = {
  [K in keyof T["credentials"]]?: (
    key: T["compoundKey"],
    state: T["state"],
  ) => Promise<T["credentials"][K]>;
};
```

Notation invokes `rotate[name]` when a new or updated consumer needs the credential and the process holds no plaintext value, or when operators pass `--credential`.

### `rotateManually`

Optional. Map of single-sentence instructions (`{ [K in keyof T["credentials"]]?: string }`) displayed in `UnobtainableCredentialError` above `--credential` and `--replace` guidance when no `rotate` handler exists for that credential.

### `rejectChange`

Optional operation-level guard (`RejectChange<T["params"]>`) checked during `plan` and `deploy` (but not `notation destroy`) for existing resources and orphan deletions:

```ts [@notation/resource]
export type RejectChange<Params> = (
  previous: Partial<Params>,
  desired: Params | undefined,
  context: RejectChangeContext,
) => string | undefined;

export type RejectChangeContext = {
  replace: boolean;
  requested?: true;
};
```

`desired` is `undefined` when the resource was removed from code. Return an error message to block the change or `undefined` to allow it; operators can bypass `rejectChange` with `--override-loss-protection <id>` when `context.requested` is `true` (see [CLI Flags](./cli-flags.md)).

### `beforeChange()`

In a stateful operation, call `beforeChange()` immediately before each request that changes the provider, including retries. If another run took the deployment lock, the check throws. The engine checks global `fetch` calls automatically except for GET and HEAD. It rejects automatic redirects on guarded writes. If you handle a redirect manually, check the destination and send the next request through the guard too.

```ts [@notation/resource]
export function beforeChange(): Promise<void>;
export function changeSignal(): AbortSignal | undefined;
```

If an SDK retries internally, pass it the signal from `changeSignal()` after the check. When available, this signal aborts if the run loses the lock or the last confirmation gets too old. A provider can still complete a request it already received.

## Operation errors

`@notation/resource` exports typed error classes used by lifecycle handlers and contribution merging.

### `ResourceNotFoundError`

Thrown by `read`, `find`, or `delete` when no matching remote resource exists:

```ts [@notation/resource]
export class ResourceNotFoundError extends Error {
  readonly _tag = "ResourceNotFoundError" as const;
  constructor(message: string, options?: ErrorOptions);
  static is(error: unknown): error is ResourceNotFoundError;
}
```

### `ResourceAlreadyExistsError`

Thrown by `create` when the provider rejects creation because a resource with the same key or unique name already exists, triggering takeover:

```ts [@notation/resource]
export class ResourceAlreadyExistsError extends Error {
  readonly _tag = "ResourceAlreadyExistsError" as const;
  constructor(message: string, options?: ErrorOptions);
  static is(error: unknown): error is ResourceAlreadyExistsError;
}
```

### `ResourceCreationUnknownError`

Thrown by `create` when the outcome is uncertain (such as a network timeout), prompting Notation to look up the resource before retrying `create`:

```ts [@notation/resource]
export class ResourceCreationUnknownError extends Error {
  readonly _tag = "ResourceCreationUnknownError" as const;
  constructor(message: string, options?: ErrorOptions);
  static is(error: unknown): error is ResourceCreationUnknownError;
}
```

### `ResourceOperationPendingError`

Thrown by `create`, `read`, `update`, or `delete` when an asynchronous provider operation has not completed yet:

```ts [@notation/resource]
export class ResourceOperationPendingError extends Error {
  readonly _tag = "ResourceOperationPendingError" as const;
  readonly retryAfterMs: number;
  readonly callbackContext?: ResourceOperationContext;
  readonly throttled: boolean;
  constructor(
    message: string,
    options: ErrorOptions & {
      retryAfterMs: number;
      callbackContext?: ResourceOperationContext;
      throttled?: boolean;
    },
  );
  static is(error: unknown): error is ResourceOperationPendingError;
}
```

`retryAfterMs` must be a finite non-negative number (throws `RangeError` otherwise). Set `throttled: true` when the provider answers that the same call can succeed later, such as for a rate limit, so that such an answer to a `read` is not taken as absence. `standardError` sets it for every error whose blueprint entry has the kind `retry`.

A `create` sets `callbackContext` only once its call to the provider has applied, and an attempt with the context then only waits or checks. When the attempts run out after an attempt with a context, the reconciler treats the create's outcome as unknown: it keeps the "creating" record, and the next deploy looks the resource up before it creates it again. When the attempts run out after an attempt with no context, the create made nothing, and the reconciler writes back the record that the create started from.

### `standardError`, `standardCreateError` and `createdError`

These three functions map an error of a provider call to the error that deploy expects, and return it for the caller to throw. A provider package wraps each one in an error mapper of its own, such as `mapToStandardError` in `@notation/cloudflare`, and a resource ends the `catch` of each call with `throw` and a mapper, such as `throw mapToStandardError(error)`:

```ts [@notation/resource]
export interface StandardErrorOptions {
  readonly known?: ErrorEntry;
}

export function standardError(
  error: unknown,
  options?: StandardErrorOptions,
): unknown;

export function standardCreateError(
  error: unknown,
  options: StandardErrorOptions & { readonly outcomeUnknown: boolean },
): unknown;

export function createdError(error: unknown): ResourceCreationUnknownError;
```

::table{stack}

| Function | Use it for an error of | Returns |
| :--- | :--- | :--- |
| `standardError` | any call that the two rows below don't cover | `ResourceOperationPendingError` with `throttled: true` and `retryAfterMs: 10_000` for a `retry` error. The error itself otherwise |
| `standardCreateError` | the call that creates the resource | `ResourceCreationUnknownError` when the create may have made the resource. `ResourceAlreadyExistsError` for an `already exists` error. What `standardError` returns otherwise |
| `createdError` | a call that `create` makes after the resource exists, such as one that sets a log group's retention | `ResourceCreationUnknownError`, so that deploy reads the resource and updates it to match the config |

::

`known` is the blueprint error (`ErrorEntry` from `@notation/blueprints-core`) that the error matched. Without `known`, the functions call `matchError(error)`, which reads the blueprint error from an error that a Blueprints client threw. A `catch` that has already called `matchError(error, client.method)` passes the result on as `known`. **Passing `known` is authoritative, even as `undefined`**: `undefined` then means that the call's blueprint doesn't list the error, and the functions don't fall back to `matchError(error)`.

`standardCreateError` treats the create as one that may have made the resource as follows:

- When the blueprint error sets `callMayHaveApplied`, that value is used.
- Otherwise, the create may have made the resource when `outcomeUnknown` is `true` and the error has no blueprint error, or has the kind `retry` or `unknown`.

The provider package sets `outcomeUnknown` from the error alone: it is `true` for a network failure, a timeout, a cancelled call or a server error.

`standardError` and `standardCreateError` return `unknown` because they return an error that they don't map unchanged, and a `catch` can catch any value.

### `ContributionConflictError`

Thrown by `mergeContributions` when two contributors (or `config` and a contribution) set the same leaf path to different values:

```ts [@notation/resource]
export class ContributionConflictError extends Error {
  readonly resourceId: string;
  readonly path: string;
  readonly contributors: [string, string];
  constructor(
    resourceId: string,
    path: string,
    contributors: [string, string],
    values: [unknown, unknown],
  );
}
```

## Stateless resources

Wrap an existing `ResourceClass` or `CredentialSourceClass` with `stateless(Source, definition)` from `@notation/resource` to build a resource for stateless deployments. See [Stateless drivers](../authoring/resources.md#stateless-drivers) for a worked example.

### `stateless`

```ts [@notation/resource]
export type StatelessDeployContext = {
  credential(marker: CredentialMarker): Promise<unknown>;
  until<T>(
    read: () => Promise<T>,
    confirmed?: (result: T) => boolean,
    retryAfterMs?: number,
  ): Promise<T>;
  change<T>(
    kind: "create" | "update",
    write: (context?: ResourceOperationContext) => Promise<T>,
  ): Promise<T>;
};

export type StatelessOptions<
  R extends BaseResource,
  K extends keyof R["config"],
  Named extends boolean,
> = OptionalIfAllPropertiesOptional<
  "config",
  Pick<R["config"], K> & { [P in Exclude<keyof R["config"], K>]?: never }
> &
  OptionalIfAllPropertiesOptional<
    "dependencies",
    {
      [D in keyof R["dependencies"]]: StatelessResource<
        Extract<R["dependencies"][D], BaseResource>
      >;
    }
  > &
  (Named extends true ? { name: string; owner: string } : {});

export function stateless<
  R extends BaseResource,
  K extends keyof R["config"] & string,
  Named extends boolean = false,
>(
  Source: new (id: string, options: any) => R,
  definition: {
    config: readonly K[] & ({} extends Omit<R["config"], K> ? unknown : never);
    named?: Named;
    deploy: [R] extends [BaseCredentialSource]
      ? "source"
      : (
          resource: R,
          context: StatelessDeployContext,
          options: StatelessOptions<R, K, Named>,
        ) => Promise<R["output"]>;
  },
): new (
  id: string,
  options: StatelessOptions<R, K, Named>,
) => StatelessResource<R>;
```

Key behaviours of `stateless()` and `StatelessResource`:

- **Restricted surface** – Instances expose only `id`, `output`, `outputRef`, and `credentials`, hiding stateful lifecycle methods and `~state`.
- **Observable config only** – `config` must include every required key of `Source["config"]`. Unlisted keys are rejected at compile time and runtime with `Cannot observe <key> on <id>`.
- **Explicit naming (`named: true`)** – Requires `{ name, owner }` on constructor options alongside `config` and `dependencies`. Any other top-level option throws `Unsupported stateless option`.
- **Stateless dependencies** – Every entry in `dependencies` must be a `StatelessResource` instance; passing a stateful resource throws `Expected a stateless dependency`.
- **Sensitive credentials only** – Passing a `CredentialRef` into a config field whose schema item does not set `sensitive: true` throws at declaration time.
- **Credential sources (`deploy: "source"`)** – Wraps a `BaseCredentialSource` so `deployStateless` resolves its `revision` through `read` and loads its value once per deployment on demand via `context.credential(marker)`.

### `StatelessSecret`

For a [writable credential](../core/secrets.md#external-sources-writable-credentials), extend `StatelessSecret<R>` from `@notation/resource`. The source `R` must expose `credentials.value` as a `CredentialRef<string>`. Call `super(source, { config, claim, write })`. Pass the `SecretInput` fields in `config`. Use `claim()` to reject duplicate writers for the same destination. In `write(context, loadInput)`, check the destination before calling `await loadInput()` so an existing key doesn't require its bootstrap credential.

A service can call `secret.contribute({ initialValue: randomKey({ bytes: 32 }) })` during the same resource collection. If you construct the secret outside a collection, contribute outside a collection before deploying it. Deployment requires exactly one producer, whether configured directly or contributed. Reading `secret.credentials.value` never invokes the writer.

### `StatelessDeployContext` methods

Inside `deploy(resource, context, options)`, use `context` for provider polling, tracked mutations, and credential loading:

| Method | Behaviour |
| :--- | :--- |
| `context.until(read, confirmed?, retryAfterMs?)` | Polls `read` with `ResourceOperationPendingError` retries until `confirmed` returns `true` or attempts run out |
| `context.change(kind, write)` | Emits `reconciler.deploy.decision` and runs `write` with `ResourceOperationPendingError` retries and `callbackContext` |
| `context.credential(marker)` | Verifies `marker` points to a dependency credential source, loads its value once per deployment, scrubs returned strings, validates the value, and returns it |

`retryAfterMs` defaults to `1000`, and `kind` accepts `"create"` or `"update"`. If `deploy` finishes without calling `context.change()`, `deployStateless` emits a `"noop"` decision.

### Graph collection mode

`collectResourceGraph(fn, opts)` accepts `mode?: "stateful" | "stateless"` (default `"stateful"`). After evaluation finishes, it checks every collected resource with `statelessDriver(resource)` and throws if any resource does not match `mode`.
