# Resource SDK

Use the built-in provider functions for [AWS](../providers/aws/overview.md) and [Cloudflare](../providers/cloudflare/overview.md). Use a resource type to declare a class from an installed TypeScript package. Both forms add nodes to the same deployment graph.

## notation.ResourceType

| Field | Type | Example |
| --- | --- | --- |
| `provider` | `str` | `"@shop/stock/resources"` |
| `kind` | `str` | `"shop/stock/Warehouse"` |

`resource.declare(id, config, options)` needs `notation.Infra` and returns a `notation.ResourceRef`. Config must encode to an object. Use a struct with `std.Json` or a map. Omit the options for a standalone resource.

### ResourceOptions

| Field | Default | Contents |
| --- | --- | --- |
| `dependencies` | Empty map | Provider dependency names mapped to resource IDs |
| `depends_on` | Empty list | Additional ordering edges by ID |
| `group` | `.None` | `notation.Group` with a kind, ID and optional list of parent groups |

An ID identifies a single declaration in the deployment. A group associates related resources in the plan. It does not combine their lifecycles.

### ResourceRef

| Member | Result |
| --- | --- |
| `id` | Resource ID |
| `output(field)` | `notation.Output` for a provider field |
| `state_output(field)` | `notation.StateOutput` for a stable field at deployment start |
| `credential(field)` | `notation.Credential` for an issued credential |
| `contribute(field, part)` | Adds a JSON-encodable part to a field the provider collects |

The field names are the provider's names. A method returning a reference never invokes the remote API. [Declare a provider resource](../authoring/resources.md) shows a wrapper that exposes just one output.

## notation.StatelessType

Add `driver` to `provider` and `kind`. It is the export path inside the provider module, for example `"sites.Warehouse"`. A stateless driver that owns a named destination takes `identity: .Some(notation.Identity { name, owner })`. A provider may also use `service` and `expect` to check a Worker installation.

`declare` returns a `notation.StatelessRef` with `id`, `output` and `credential`. `notation.StatelessOptions` takes `dependencies` and `identity`. A driver receives its dependencies in this run. There are no old records to consult.

## Native declarations

A package implementing a native construct can call `notation.Infra.declare` with a `notation.Resource`. Its core fields are `id`, `kind` and `params`. `notation.params(struct)` encodes the fields and `notation.value(item)` encodes a single value.

| Operation | Purpose |
| --- | --- |
| `notation.Infra.declared(id)` | Check whether this declaration program already added an ID |
| `notation.Infra.contribute(id, field, value)` | Supply a part of an existing field |
| `notation.Infra.check(id, field, validate)` | Register a check on the resolved field |
| `notation.Infra.refuse(message)` | Report a declaration problem before apply |
| `notation.Infra.app()`, `notation.Infra.stage()` | Read the selected deployment identity |

Native operations have to be registered in the engine. A new type string alone does not implement them. For a package users can install independently, export the class through the [TypeScript resource SDK](../../../docs/reference/resource-sdk.md) and declare it through `ResourceType`.
