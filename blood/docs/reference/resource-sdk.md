# Resource SDK

Notation Deploy infrastructure programs in Blood declare built-in AWS and Cloudflare resources through provider packages, or declare custom resource classes exported by installed TypeScript packages via `notation.ResourceType` and `notation.StatelessType`. Both emit nodes into the same `notation.Manifest` graph.

## Installed provider resources

Use `notation.ResourceType` to declare any stateful resource class written with the TypeScript `@notation/resource` SDK, and `notation.StatelessType` for stateless drivers.

A stateful provider class must set `deletes` to the name of any data that deletion would lose, or `false` if the code can recreate it. The class can also set `readLag` to the number of seconds that a read might return an old value after an update, or supply a function that returns that interval for a field. Define both on the [TypeScript class](../../../docs/reference/resource-sdk.md).

### `notation.ResourceType`

```blood [blood/packages/notation/provider.blood]
pub struct ResourceType {
    pub provider: str
    pub kind: str
}

pub struct ResourceOptions {
    pub dependencies: Map<str, str> = Map.new()
    pub depends_on: Vec<str> = []
    pub group: Option<Group> = .None
}

pub struct ResourceRef {
    pub id: str
}
```

Call `resource.declare(id, config, options)` inside a function with `needs { notation.Infra }`:

| Field | Description |
| :--- | :--- |
| `provider` | Package or subpath specifier exporting the TypeScript resource class |
| `kind` | Three-segment resource type identifier such as `"shop/stock/Warehouse"` |
| `dependencies` | Map from provider dependency names to declared resource IDs |
| `depends_on` | Additional explicit ordering dependency IDs |
| `group` | Optional `notation.Group` associating related nodes in plans |

`config` must serialize to a JSON object (a `std.Json` struct or map). Empty `provider`, `kind`, or `id`, or a non-object `config`, records a refusal on `notation.Infra`.

### `notation.ResourceRef`

| Member | Behavior |
| :--- | :--- |
| `ref.id` | Declared resource ID |
| `ref.output(field)` | Returns `notation.Output` for a provider output field |
| `ref.state_output(field)` | Returns `notation.StateOutput` for an immutable field read at deploy start |
| `ref.credential(field)` | Returns `notation.Credential` for a provider-issued credential |
| `ref.contribute(field, part)` | Contributes a JSON-encodable fragment to a collected field |

Field names match the TypeScript provider schema. Returning a reference never invokes a remote API.

### `notation.StatelessType`

```blood [blood/packages/notation/provider.blood]
pub struct StatelessType {
    pub provider: str
    pub kind: str
    pub driver: str
}

pub struct StatelessOptions {
    pub dependencies: Map<str, str> = Map.new()
    pub identity: Option<Identity> = .None
}

pub struct StatelessRef {
    pub id: str
}
```

`driver` names the export path inside the provider module (for example `"sites.Warehouse"`). Calling `declare` in a stateful app, or declaring `ResourceType` in a stateless app, fails manifest validation. `StatelessRef` exposes `id`, `output(field)`, and `credential(field)`.

## Infrastructure service

`notation.Infra` collects declarations, offers, contributions, checks, and refusals during graph evaluation:

| Operation | Description |
| :--- | :--- |
| `Infra.app()` | Returns the active app name |
| `Infra.stage()` | Returns the resolved deployment stage |
| `Infra.declare(resource)` | Appends a `notation.Resource` to the manifest |
| `Infra.declared(id)` | Reports whether this evaluation already declared `id` |
| `Infra.check(id, param, validate)` | Registers a validation callback for a resolved parameter |
| `Infra.mapping(input)` | Registers or resolves a positional `map` callback input |
| `Infra.answer(result)` | Writes a `CheckResult` when running in check mode |
| `Infra.contribute(id, param, value)` | Adds a separate contribution fragment to a parameter |
| `Infra.append(id, param, value, placement)` | Adds a contribution using an explicit `Placement` |
| `Infra.add_function(function)` | Records a compiled Lambda, Worker, or Durable Object handler |
| `Infra.add_namespace(options)` | Registers a Durable Object namespace definition |
| `Infra.offer(offer)` | Declares what a service contributes to functions that need it |
| `Infra.function(resource)` | Looks up the primary `Function` bound to a resource ID |
| `Infra.refuse(problem)` | Records a validation error that aborts plan and deploy |

`Infra.Program(app)` handles `notation.Infra` in generated declaration binaries. When `NOTATION_CHECK=1`, it evaluates the requested check or mapping callback and writes a single `CheckResult` JSON object; otherwise it connects offers, arranges contributions, resolves dependency edges, and prints `notation.Manifest` JSON.

### Contributions and placement

`notation.Placement` controls how `Infra.append` orders fragments on collected fields:

| Variant | Behavior |
| :--- | :--- |
| `.Config` | Merges into the base configuration before sorted contributions |
| `.Separate` | Appends as an independent contribution sorted canonically |
| `.Together` | Merges into a single group that Deploy includes or omits together |

Native collected fields are `Bindings`, `TailConsumers`, and `DurableObjectTransferSources` on `WorkerScript`, `Value` on `KVJsonValue`, `Environment` on `LambdaFunction`, and `PolicyDocument` on `LambdaRolePolicy`. External TypeScript resources treat any contributed field as collected.

When merging fragments with `notation.merge`, lists concatenate except on `Value` and `Environment`, where a list replaces the field value. Conflicting leaf values report the offending path via `notation.conflict`.

## Manifest and resource types

Each node in `notation.Manifest` is a `notation.Resource`:

```blood [blood/packages/notation/manifest.blood]
@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Resource {
    pub id: str
    @std.Json(rename: "type")
    pub kind: str
    @std.Json(omit_empty)
    pub provider: str = ""
    @std.Json(omit_empty)
    pub driver: str = ""
    pub group: Option<Group> = .None
    pub params: Map<str, std.json.Value>
    @std.Json(omit_empty)
    pub checks: Vec<str> = []
    @std.Json(omit_empty)
    pub protected: Vec<str> = []
    @std.Json(omit_empty)
    pub dependencies: Map<str, str> = Map.new()
    @std.Json(omit_empty)
    pub collected: Map<str, Collected> = Map.new()
    @std.Json(omit_empty)
    pub fixed_dependencies: Option<Vec<str>> = .None
    @std.Json(omit_empty)
    pub state_target: Option<bool> = .None
    pub writer: bool = false
    @std.Json(omit_empty)
    pub identity: Option<Identity> = .None
    pub depends_on: Vec<str> = []
    pub fixed: Vec<str> = []
    pub generated_name: bool = false
    @std.Json(omit_empty)
    pub build: Option<FileBuild> = .None
}

@derive(std.Json)
pub struct Identity {
    pub name: str
    pub owner: str
    @std.Json(omit_empty)
    pub service: Option<str> = .None
    @std.Json(omit_empty)
    pub expect: Option<ExpectedWorker> = .None
}

@derive(std.Json)
pub enum ExpectedWorker {
    Absent
    Serving { url: str, version: str, enabled: bool, verify_only: bool }
}

@derive(std.Json, Eq)
pub struct Group {
    @std.Json(rename: "type")
    pub kind: str
    pub id: str
    pub parents: Vec<GroupId> = []
}
```

Every `id` must be unique in a manifest except for child resources prefixed with `<parentId>:`. `Group.parents` lists ancestor groups from outermost down to immediate parent. `ExpectedWorker` lets stateless Worker deployments abort if the live Worker state changed between inspection and publish.

## Value and reference helpers

`notation` encodes lazy output references, state references, interpolated strings, and derived computations as JSON marker objects:

| Type or helper | Wire marker or behavior |
| :--- | :--- |
| `notation.output(resource, name)` | Encodes `{ "$output": { "resource", "name" } }` |
| `notation.optional_output(resource, name)` | Adds `"optional": true` so absent outputs are omitted |
| `notation.state_output(resource, name)` | Encodes `{ "$state": { "resource", "name" } }` |
| `notation.Joined { parts }` | Encodes `{ "$text": [...] }` for strings containing outputs |
| `notation.all(refs)` | Encodes `{ "$derived": { "input": [...] } }` waiting on all inputs |
| `.map(fn)` | Attaches a positional callback index on `Output`, `Joined`, or `Derived` |
| `notation.params(struct)` | Encodes a `std.Json` struct into `Map<str, std.json.Value>` |
| `notation.value(item)` | Encodes any `std.Json` value into `std.json.Value` |
| `notation.check<T>(id, param)` | Validates a resolved parameter against Blood type `T` |
| `notation.same(a, b)` | Compares JSON values treating safe JS numbers by numeric value |

`StateOutput` may appear only inside contributions and never inside a resource's base config; it adds no dependency edge. Credentials and state outputs must be passed whole and cannot be placed inside `Joined` text or `.map()` callbacks.

## Resource IDs

`notation.Id` is a `Copy` handle holding up to `64` bytes of a logical ID:

| Helper | Validation rule |
| :--- | :--- |
| `notation.Id.new(text)` | Requires `1` to `64` bytes |
| `notation.checked_id(declared_by, text)` | Allows `1` to `64` ASCII letters, digits, hyphens, or underscores |
| `notation.resource_id(declared_by, text)` | Allows `1` to `64` bytes verbatim including prefixes such as `index:` |

`Id` implements `std.Show`, so it can be interpolated into derived IDs such as `"${queue.id}-failed"`.

## Native provider contract

Built-in Blood providers expose resource metadata as `notation.Kind` and operate on `notation.Instance` values:

```blood [blood/packages/notation/resource.blood]
pub const MAX_OPERATION_ATTEMPTS: u64 = 30

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Kind {
    pub provider: str = ""
    pub source: bool = false
    pub sensitive: Map<str, Vec<str>> = Map.new()
    pub sensitive_parts: Map<str, Vec<SensitivePath>> = Map.new()
    pub reads: bool = true
    pub read_lags_create: bool = false
    pub stable: Vec<str> = []
    pub required: Vec<str> = []
    pub credentials: Vec<str> = []
    pub rotates: Vec<str> = []
    pub manual: Map<str, str> = Map.new()
    pub names: Vec<NameRule> = []
    pub primary: str
    pub primary_keys: Vec<str> = []
    pub secondary: Vec<str> = []
    pub fixed: Vec<str> = []
    pub create_first: bool = false
    pub hidden: Vec<str> = []
    pub updatable: Vec<str> = []
    pub defaults: Map<str, std.json.Value> = Map.new()
    pub changing: Vec<str> = []
    pub finds: bool = false
    pub blocks: Vec<str> = []
    pub checks_changes: bool = false
    pub delete_takes_dependents: bool = false
    pub keep: Option<str> = .None
    pub protect: bool = false
}

@derive(std.Json)
pub struct NameRule {
    pub param: str
    pub prefix: str = ""
    pub max: u64
    pub ending: str = ""
}

@derive(std.Json)
pub struct Instance {
    pub id: str
    pub config: Map<str, std.json.Value> = Map.new()
    @std.Json(rename: "type")
    pub kind: str
    pub params: Map<str, std.json.Value>
    pub outputs: Map<str, std.json.Value>
}

pub enum Fault {
    NotFound(str)
    Exists(str)
    Unknown(str)
    Refused(str)
}
```

| Helper | Behavior |
| :--- | :--- |
| `kind.is_stable(field)` | Returns true for non-hidden keys, fixed params, generated names, and `stable` outputs |
| `notation.name_part(base)` | Normalizes `base` into lowercase hyphen-separated alphanumeric words |
| `notation.name_body(rule, app, stage, id)` | Builds `<prefix><app>--<stage>--<base>` trimmed to leave room for `-<8hex><ending>` |
| `instance.get(name)` | Looks up `params` first and falls back to `outputs` |
| `instance.output(name)` | Looks up `outputs` first and falls back to `params` |
| `instance.text(name)` | Returns the string value of `get(name)` or empty text |
| `fault.message()` | Extracts the error message from any `Fault` variant |

### External provider RPC bridge

Installed TypeScript provider classes execute inside the same graph subprocess as the declarations that use them. The Blood CLI registers types and dispatches lifecycle calls through the `Provider` service using `ProviderCall` (`op` values `create`, `find`, `read`, `update`, `delete`) and `ProviderReply` (`output`, `invalidFields`, `problem`). Errors map to `notation.Fault` (`not-found`, `exists`, `unknown`, or `Refused`); losing the subprocess during `create` maps to `Fault.Unknown` so the next deploy performs recovery lookup.

New user-defined provider types should be authored with the TypeScript [Resource SDK](../../../docs/reference/resource-sdk.md) and declared from Blood via `notation.ResourceType`.
