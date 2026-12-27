# Vectorize

A Vectorize index stores vectors of a fixed size and ranks them by distance from a query. A metadata index lets the query filter by a property. Give the Cloudflare token **Vectorize Edit**.

## Declare an index

Use the same dimensions and metric as the model that produces the vectors.

```blood [infra/search.blood]
let products = cloudflare.vectorize_index(
    id: "index:products",
    name: "shop--dev--products",
    description: .Some("Product embeddings"),
    config: .Dimensions { dimensions: 768, metric: .Cosine },
)
products.metadata(
    id: "metadata:color",
    property: "product.color",
    index_type: .String,
)
```

The index name must be unique within the account. Use 2 to 64 lowercase letters, digits, hyphens or underscores. Begin with a letter and end with a letter or digit. The [output](../../core/outputs-and-contributions.md) `products.name()` refers to the deployed index name.

## Choose the vector shape

`.Dimensions` accepts 32 to 1,536 dimensions. Cloudflare supports specific sizes in that range. Choose `.Cosine` or `.DotProduct` for a higher score on closer matches, or `.Euclidean` for a lower score.

To let the model determine both settings, use a preset.

```blood [infra/search.blood]
let descriptions = cloudflare.vectorize_index(
    id: "index:descriptions",
    name: "shop--dev--descriptions",
    config: .Preset("@cf/baai/bge-base-en-v1.5"),
)
```

| Preset | Dimensions |
| --- | --- |
| `@cf/baai/bge-small-en-v1.5` | 384 |
| `@cf/baai/bge-base-en-v1.5` | 768 |
| `@cf/baai/bge-large-en-v1.5` | 1024 |
| `openai/text-embedding-ada-002` | 1536 |
| `cohere/embed-multilingual-v2.0` | 768 |

## Filter by metadata

Create up to ten metadata indexes per Vectorize index. Set `index_type` to `.String`, `.Number` or `.Boolean`. A property name can have one nested level, such as `product.color`. Use at most 512 UTF-8 bytes, no double quotes and no leading dollar sign.

Deploy waits for two consecutive reads to confirm a queued create or delete. This can take several minutes. A metadata index covers vectors written after its creation. Upsert older vectors again before relying on the filter.

## Replace or remove an index

The name, description and vector shape are fixed. To keep existing vectors, create a second index and populate it before moving readers. A replacement deletes all vectors in the first index.

```sh [Terminal]
notation plan --live --replace index:products --override-loss-protection index:products
```

The CLI prints the [deployment command](../../cli/deploy.md) for the recorded instance. Its metadata indexes are recreated with it. A separate replacement of just the metadata index needs its own ID on both flags. Reindex the existing vectors afterwards.

Removing an index declaration or running `notation destroy --live` deletes its vectors. Loss protection applies to replacement. It cannot move data to another account.
