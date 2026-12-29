# Vectorize

Vectorize is Cloudflare's vector database. An index stores vectors such as product description embeddings, and queries return the nearest matches. Notation Deploy creates and deletes indexes and metadata indexes, while your application inserts and queries vectors.

Deploying Vectorize resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Vectorize: Edit** permission (see [Cloudflare Overview](./overview.md)).

## Declare an index

Call `notation.cloudflare.vectorize_index` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/search.blood]
pub fn declare_search() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let products = notation.cloudflare.vectorize_index(
        id: "products",
        name: "$prefix--products",
        description: .Some("Embeddings of product descriptions"),
        config: .Dimensions { dimensions: 768, metric: .Cosine },
    )
}
```

Include the app and stage in `name`, because Deploy fails when the account already has an index with that name. Call `products.name()` to expose the deployed index name as an [output](../../core/outputs-and-contributions.md).

## Bind an index to a Worker

Pass the index handle to `.Vectorize` in the [Worker bindings](./workers.md#shared-bindings).

```blood [infra/search.blood]
search.add_bindings([("PRODUCTS", .Vectorize(products))])
```

Deploy reads the index name from the `IndexName` output. A Blood handler that needs `notation.cloudflare.Env` can query by vector ID. The call fails with `notation.cloudflare.BadBinding` if it cannot decode the result.

```blood [runtime/search.blood]
let result = notation.cloudflare.rpc<std.json.Value>("PRODUCTS", "queryById", [notation.value(id)])?
```

In a JavaScript Worker, call `env.PRODUCTS.queryById(id)`.

## Dimensions and metric

Set `dimensions` to match the output length of your embedding model. The metric determines how queries score matches:

| Metric | Closer matches |
| :--- | :--- |
| `.Cosine` | Higher score |
| `.DotProduct` | Higher score |
| `.Euclidean` | Lower score |

Instead of setting dimensions and metric manually, pass `.Preset` to match a supported embedding model:

```blood [infra/search.blood]
let articles = notation.cloudflare.vectorize_index(
    id: "index:articles",
    name: "$prefix--articles",
    config: .Preset("@cf/baai/bge-base-en-v1.5"),
)
```

Every preset uses `.Cosine` similarity:

| Preset | Dimensions |
| :--- | :--- |
| `@cf/baai/bge-small-en-v1.5` | 384 |
| `@cf/baai/bge-base-en-v1.5` | 768 |
| `@cf/baai/bge-large-en-v1.5` | 1024 |
| `openai/text-embedding-ada-002` | 1536 |
| `cohere/embed-multilingual-v2.0` | 768 |

## Filter by metadata

Declare a metadata index for each metadata property you filter on in queries:

```blood [infra/search.blood]
products.metadata(
    id: "category",
    property: "category",
    index_type: .String,
)
products.metadata(
    id: "metadata:price",
    property: "offer.price",
    index_type: .Number,
)
```

Deploy metadata indexes before inserting vectors. A metadata index covers only vectors inserted or upserted after creation; upsert existing vectors again before relying on a new filter.

Cloudflare queues metadata index creates and deletes. Deploy waits for two consecutive reads (30 seconds apart) to confirm each change, which can take one to three minutes. If a deploy stops waiting, run the same deploy again before editing metadata index declarations so queued mutations do not leave unmanaged indexes behind.

Each Vectorize index supports up to 10 metadata indexes. To swap one at the limit, remove the old declaration and deploy, then add the new declaration and deploy again.

### Change a metadata index

Cloudflare cannot update a metadata index in place. Changing `property` or `index_type` fails during plan and deploy. To change a property's type, replace the metadata index and then upsert your vectors again:

```sh [Terminal]
notation plan --live --replace cloudflare:vectorize-metadata-index:category --override-loss-protection cloudflare:vectorize-metadata-index:category
```

## Change or delete an index

Cloudflare cannot modify a Vectorize index after creation, not even its description. Changing `name`, `description`, or `config` fails during plan and deploy.

To switch embedding models without downtime, declare a second index with a new `id` and `name`, backfill vectors into it, switch readers, and then remove the old index. If you do not need existing vectors, replace the index in place:

```sh [Terminal]
notation plan --live --replace cloudflare:vectorize-index:products --override-loss-protection cloudflare:vectorize-index:products
```

The [plan](../../cli/plan.md) output prints the [`notation deploy`](../../cli/deploy.md) command for the recorded instance. Deploy deletes the old index first and recreates its metadata indexes afterward. If Cloudflare rejects the new config, the index remains missing until a valid config is deployed.

Deploy and destroy ask for approval before deleting vectors and metadata. Deleting just a metadata index loses the index of existing vectors. After recreating it, upsert those vectors again. Changing `CLOUDFLARE_ACCOUNT_ID` always fails.

## Reference

### VectorizeIndex

`notation.cloudflare.vectorize_index(options: VectorizeOptions) -> VectorIndex` declares `cloudflare/vectorize/VectorizeIndex`, deriving `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and returning a handle with `index.name()` exposing `IndexName`:

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, 1 to 64 bytes |
| `name` | Required immutable index name, unique in the account |
| `config` | Required immutable `VectorConfig` vector shape |
| `description` | Optional immutable index description |

`name` must be 2 to 64 lowercase ASCII letters, digits, `-`, or `_`, starting with a letter and ending with a letter or digit. `VectorConfig` accepts `.Dimensions { dimensions, metric }` or `.Preset(str)`. `dimensions` must be between `32` and `1,536`, though Cloudflare rejects specific values inside that range.

`notation plan --live` detects an index deleted outside Notation and recreates it empty. Plan does not compare `description` or `config` with Cloudflare.

### VectorizeMetadataIndex

`VectorIndex.metadata(options: MetadataOptions)` declares `cloudflare/vectorize/VectorizeMetadataIndex`, deriving `AccountId` and `IndexName` from the parent index:

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state |
| `property` | Required immutable metadata property path |
| `index_type` | Required immutable `IndexType` value type |

`property` must be 1 to 512 UTF-8 bytes, contain no `"` and no leading `$`, and use at most one `.` for nested properties (such as `offer.price`). `IndexType` accepts `.String`, `.Number`, or `.Boolean`. For strings, Cloudflare indexes only the first 64 bytes.

Deploy fails if the property already has an unmanaged metadata index. Avoid declaring the same property twice on one index, because removing either declaration deletes the index. `notation plan --live` detects a missing metadata index and recreates it without covering existing vectors; plan does not compare `index_type`.

### Permissions

| Resource | Permission |
| :--- | :--- |
| `VectorizeIndex` | Vectorize: Edit |
| `VectorizeMetadataIndex` | Vectorize: Edit |
