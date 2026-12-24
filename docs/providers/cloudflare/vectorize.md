# Vectorize

Vectorize is Cloudflare's vector database. An index stores vectors, such as the embeddings of product descriptions, and a query returns the vectors nearest to the one it sends. Notation creates and deletes the index. Your code inserts and queries the vectors.

Deploying an index requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Vectorize: Edit** permission (see [Cloudflare Overview](./overview.md)).

## Declare an index

Declare an index with `vectorize.VectorizeIndex` from `@notation/cloudflare/resources`. This index stores vectors of 768 numbers, and compares them by cosine similarity:

```ts [infra/search.ts]
import { deployment } from "@notation/core";
import { vectorize } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const products = new vectorize.VectorizeIndex("index:products", {
  config: {
    IndexName: `${app}--${stage}--products`,
    Description: "Embeddings of the product descriptions",
    Config: { dimensions: 768, metric: "cosine" },
  },
});
```

Put the app and stage in `IndexName`, because deploy fails when the account already has an index with the name.

`$worker` can't bind a Vectorize index yet. Insert and query vectors through [Cloudflare's REST API](https://developers.cloudflare.com/api/resources/vectorize/).

## Dimensions and metric

`dimensions` must be the length of the vectors that your embedding model returns. The metric decides how a query scores a match:

| `metric` | Closer matches have |
| :--- | :--- |
| `"cosine"` | A higher score |
| `"dot-product"` | A higher score |
| `"euclidean"` | A lower score |

In place of both, `Config` can name the embedding model as a `preset`:

```ts [infra/search.ts]
export const articles = new vectorize.VectorizeIndex("index:articles", {
  config: {
    IndexName: `${app}--${stage}--articles`,
    Config: { preset: "@cf/baai/bge-base-en-v1.5" },
  },
});
```

Each preset uses the `"cosine"` metric, and sets the dimensions of its model:

| `preset` | Dimensions |
| :--- | :--- |
| `"@cf/baai/bge-small-en-v1.5"` | 384 |
| `"@cf/baai/bge-base-en-v1.5"` | 768 |
| `"@cf/baai/bge-large-en-v1.5"` | 1024 |
| `"openai/text-embedding-ada-002"` | 1536 |
| `"cohere/embed-multilingual-v2.0"` | 768 |

## Change an index

Cloudflare can't change an index after it is created, not even its description. To apply a change, Notation has to delete the index with its vectors and create an empty one. `notation plan` and `notation deploy` therefore fail when `IndexName`, `Description` or `Config` changes.

To move to another embedding model and keep search working, use a second index:

1. Declare another `VectorizeIndex` with a new ID and a new `IndexName`, and deploy.
2. Insert the vectors of the new model into the new index, and change your queries to use it.
3. Remove the old index from your code, and deploy. Deploy deletes the old index and its vectors.

If you don't need the vectors, change the config and replace the index in place. Plan the replace first:

```sh [Terminal]
@pm.run("notation", "plan --replace index:products --override-loss-protection index:products")
```

The plan ends with the [`notation deploy`](../../cli/deploy.md) command that replaces the index. Deploy deletes the old index first. If Cloudflare then refuses the new config, the index is missing until you deploy a config that Cloudflare accepts.

This protection covers only a replace. When you remove an index from your code, the next deploy deletes the index and its vectors. `notation destroy` also deletes them.

A change to `CLOUDFLARE_ACCOUNT_ID` always fails. Set it back, or deploy to another stage.

## Reference

### `VectorizeIndex`

`vectorize.VectorizeIndex` (`cloudflare/vectorize/VectorizeIndex`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters, all immutable:

| Parameter | Description |
| :--- | :--- |
| `IndexName` | Required name, unique in the account. 2 to 64 lowercase letters, digits, `-` and `_`. It starts with a letter, and ends with a letter or a digit |
| `Config` | Required. Either `{ dimensions, metric }` or `{ preset }` |
| `Description` | Optional description. Cloudflare removes spaces from both ends |

`dimensions` is a whole number from 32 to 1536. Cloudflare refuses some sizes in that range, such as 33 and 1532, and deploy then fails with Cloudflare's message.

`notation plan` finds an index that was deleted outside Notation, and the next deploy creates it again without its vectors. It doesn't compare the description or the config with Cloudflare, so it doesn't notice an index that was deleted and created again with another config.
