# Declare a provider resource

Suppose a team already maintains a TypeScript provider for warehouse inventory. You can give callers a Blood function that declares a warehouse and returns its URL. The package supplies the operations for both engines.

## Identify the class

Install the provider and the matching `@notation/cli` in the project. Find two strings in the provider's [resource definition](../../../docs/authoring/resources.md).

- `provider` is the package export that Notation can import during deploy and destroy.
- `kind` is the class's resource type. It includes the provider and service.

For this example, assume `@shop/stock/resources` exports the class for `shop/stock/Warehouse`. It takes a lowercase `name` and returns a lowercase `url`.

```blood [infra/stock.blood]
@derive(std.Json)
pub struct Warehouse {
    pub name: str
}

pub fn stock() -> notation.Output needs { notation.Infra } {
    let warehouses = notation.ResourceType {
        provider: "@shop/stock/resources",
        kind: "shop/stock/Warehouse",
    }
    let depot = warehouses.declare("depot", Warehouse { name: "Bristol" })
    depot.output("url")
}
```

The struct controls the JSON keys passed as config. Use `@std.Json(rename: "Name")` on the field if the provider expects `Name`. You can perform local checks in `stock` and call `notation.Infra.refuse` with a message before declaring anything.

## Connect a consumer

The URL can stay unknown until the warehouse exists. Pass the reference straight to the consumer.

```blood [infra/shop.blood]
let _ = aws.lambda(
    id: "dispatch",
    code: .File("dispatch.mjs"),
    env: [("WAREHOUSE", .Output(stock()))],
)
```

Run [a live plan](../cli/plan.md) in a development stage. Check that `depot` precedes `lambda:dispatch` and that the function depends on the warehouse. A fake deploy cannot exercise an external class's operations.

If a provider takes named dependencies, pass a map of names to resource IDs as `dependencies`. A class can also accept [contributions](../core/outputs-and-contributions.md). Call `depot.contribute("field", part)` once per input. The provider decides how to combine them.

## Make cleanup possible

The package and type recorded in state let either engine load the class after you remove the declaration. Keep that export installed until the final destroy or deploy has deleted the warehouse. Changing `depot` to another ID introduces a new resource and schedules the old one for deletion.

## Use a stateless driver

For a bootstrap app with `stateless: true`, identify the driver's export as well. Suppose `@shop/stock/stateless` exports `sites.Warehouse` and the driver takes a name and owner. Reuse the `Warehouse` struct above.

```blood [infra/publish.blood]
pub fn publish() -> notation.Output needs { notation.Infra } {
    let warehouses = notation.StatelessType {
        provider: "@shop/stock/stateless",
        kind: "shop/stock/Warehouse",
        driver: "sites.Warehouse",
    }
    let depot = warehouses.declare("depot", Warehouse { name: "Bristol" },
        identity: .Some(notation.Identity { name: "bristol", owner: "shop" }),
    )
    depot.output("url")
}
```

The driver must be able to locate the warehouse on every run. You can use its output or credential in this deployment. There is no deployment record for a later [state reference](../reference/references.md). See the [resource SDK](../reference/resource-sdk.md) for the two sets of options.
