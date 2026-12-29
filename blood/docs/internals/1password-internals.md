# 1Password source

In a Blood app, `notation.one_password` declares a read and `notation.api_credential` declares a stateless writer. The Blood CLI calls `op` directly in `blood/packages/cli/one_password.blood`. Install `op` on each machine that plans or deploys and sign in there.

## Reading fields

Use `op://vault/item/[section/]field`. Name the field by its label or ID. A section restricts the search to that section. The CLI rejects ambiguous matches, archived items, empty fields, query attributes and item names that start with a dash.

At the start of a plan or deploy, the CLI fetches independent items with `op item get`. Each run keeps a cache by vault and item, so several fields of the same item need one approval and one call. If the reference depends on another resource, the CLI waits for the resolved params. The native engine prefetches independent items one at a time. For reads outside prefetch, it waits for the first approval before allowing concurrent requests.

Without tracking, the revision is `version:<item ID>:<item version>`. With tracking, the CLI hashes just the selected field. During a deploy, the CLI reuses prefetched items when loading a value for a changed binding. For other items it reads again and verifies the revision. State contains the revision and credential marker. The item and its fields stay in memory.

## Creating a credential

A writer checks for an existing item before loading or generating the initial value. Only an explicit missing-item answer permits creation. The CLI pipes the JSON template for an API Credential into `op item create -`, then reads the item back and compares the saved value. If creation is uncertain, check the item before retrying.

Each `op` call runs in its own process group with a 120-second timeout. The CLI discards raw tool output on errors because it may contain other fields of the item.

The TypeScript engine and TypeScript declarations use `@notation/1password`. The Blood CLI reads the state token and can create the 1Password item during a first install.
