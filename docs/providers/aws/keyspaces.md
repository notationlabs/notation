# Amazon Keyspaces

Amazon Keyspaces is a database that works with Apache Cassandra drivers. A user-defined type groups several fields, such as the parts of an address, so that a table can store them in one column.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`KeyspacesUserDefinedType`](#user-defined-type) | A type in a keyspace | **Untested** |

Keyspaces is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-keyspaces")
```

Notation doesn't manage keyspaces or tables. Create them outside Notation.

## User-defined type

Import the class from the path of the service, `@notation/aws/resources/keyspaces`:

```ts [infra/database.ts]
import { KeyspacesUserDefinedType } from "@notation/aws/resources/keyspaces";

export const address = new KeyspacesUserDefinedType("keyspaces:address", {
  config: {
    KeyspaceName: "shop",
    TypeName: "address",
    FieldDefinitions: [
      { name: "street", type: "text" },
      { name: "city", type: "text" },
      { name: "postcode", type: "text" },
    ],
  },
});
```

**Keyspaces can't change a type.** Declare a type with another resource ID and `TypeName`, and use it in new tables. Deploy only checks that the type still exists, and not whether its fields differ from your code.

`TypeName` starts with a lowercase letter and has up to 48 lowercase letters, digits and `_`. Deploy fails if the type already exists. A field can use another type of the same keyspace if it is frozen, such as `frozen<address>`.

Keyspaces refuses to delete a type that a table or another type uses.

## Permissions

Deploy needs `cassandra:Create` and `cassandra:Drop` for the keyspace, and `cassandra:Select` for the keyspace and the system keyspace. In a multi-region keyspace, it also needs `cassandra:CreateMultiRegionResource` and `cassandra:DropMultiRegionResource`.
