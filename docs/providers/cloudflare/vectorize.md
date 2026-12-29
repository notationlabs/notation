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

## Query an index from a Worker

Return the index from `bindings()`. Deploy then creates the index before the Worker, and `env.PRODUCTS` has the type `Vectorize`. This Worker returns the products that are most similar to the one in the URL:

```ts [runtime/search.ts]
import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { products } from "../infra/search";

export const search = $worker({
  id: "search",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ PRODUCTS: products }),
});

export default {
  async fetch(request, env) {
    const id = new URL(request.url).pathname.slice(1);
    const { matches } = await env.PRODUCTS.queryById(id, { topK: 5 });
    return Response.json(matches);
  },
} satisfies WorkerHandler<typeof search>;
```

Cloudflare processes inserts in the background, so a query can miss a vector that was just inserted.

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

## Filter by metadata

Each vector can have metadata, such as `{ category: "shoes", offer: { price: 40 } }`. A query can filter vectors by a metadata property when the index has a metadata index for it. Declare one for each property that you filter by, with `vectorize.VectorizeMetadataIndex`:

```ts [infra/search.ts]
export const byCategory = new vectorize.VectorizeMetadataIndex("metadata:category", {
  config: { PropertyName: "category", IndexType: "string" },
  dependencies: { index: products },
});

export const byPrice = new vectorize.VectorizeMetadataIndex("metadata:price", {
  config: { PropertyName: "offer.price", IndexType: "number" },
  dependencies: { index: products },
});
```

Deploy the metadata indexes before you insert vectors. A metadata index covers only the vectors that are inserted or upserted after it is created. If the index already has vectors, upsert them again. Until then, a filter treats them as if they didn't have the property.

Cloudflare queues each create and delete of a metadata index. Deploy and destroy wait until Cloudflare has processed it, which usually takes one to three minutes. Changes that are queued together are processed at about the same time. If deploy stops waiting, run it again.

Don't change a metadata index in your code while an interrupted change to it may still be queued. Run the same deploy again first. Otherwise a queued create can leave a metadata index that Notation has no record of, and a queued delete can remove one that your code has again.

An index can have 10 metadata indexes. To swap one of 10 for another property, remove the old one from your code and deploy, then add the new one and deploy again.

### Change a metadata index

Cloudflare can't change a metadata index. To apply a change to `PropertyName` or `IndexType`, Notation has to delete the metadata index and create another one, which doesn't cover the vectors that are already stored. `notation plan` and `notation deploy` therefore fail when one of them changes.

To filter by another property, declare another `VectorizeMetadataIndex` with a new ID, and remove the old one when your queries no longer use it.

To change the type of a property, replace the metadata index:

1. Change `IndexType`, and plan the replace:

   ```sh [Terminal]
   @pm.run("notation", "plan --replace metadata:category --override-loss-protection metadata:category")
   ```

2. Run the `notation deploy` command at the end of the plan. Until step 3 is done, filters treat the vectors that are already stored as if they didn't have the property.
3. Upsert your vectors again.

## Change an index

Cloudflare can't change an index after it is created, not even its description. To apply a change, Notation has to delete the index with its vectors and create an empty one. `notation plan` and `notation deploy` therefore fail when `IndexName`, `Description` or `Config` changes.

To move to another embedding model and keep search working, use a second index:

1. Declare another `VectorizeIndex` with a new ID and a new `IndexName`. Declare its metadata indexes too, with new IDs, and deploy.
2. Insert the vectors of the new model into the new index, and change your queries to use it.
3. Remove the old index from your code, and deploy. Deploy deletes the old index and its vectors.

If you don't need the vectors, change the config and replace the index in place. Plan the replace first:

```sh [Terminal]
@pm.run("notation", "plan --replace index:products --override-loss-protection index:products")
```

The plan ends with the [`notation deploy`](../../cli/deploy.md) command that replaces the index. Deploy deletes the old index first. If Cloudflare then refuses the new config, the index is missing until you deploy a config that Cloudflare accepts. Deploy also creates the metadata indexes of the index again.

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

### `VectorizeMetadataIndex`

`vectorize.VectorizeMetadataIndex` (`cloudflare/vectorize/VectorizeMetadataIndex`) derives `AccountId` and `IndexName` from its `index` dependency, a `VectorizeIndex`. It accepts these config parameters, both immutable:

| Parameter | Description |
| :--- | :--- |
| `PropertyName` | Required name of the metadata property, 1 to 512 bytes in UTF-8. For a nested property, put a dot between the parent and the property, as in `offer.price`. Only one level of nesting is possible. The name can't start with `$` or contain `"` |
| `IndexType` | Required type of the property's values: `"string"`, `"number"` or `"boolean"` |

For a string, Cloudflare indexes only the first 64 bytes of the value.

Deploy fails when the property already has a metadata index that Notation didn't create. Delete that one first, and wait until Cloudflare no longer lists it. Don't declare the same property of an index twice, because deploy can't always notice it. Both declarations then share a metadata index, and removing either of them deletes it.

`notation plan` finds a metadata index that was deleted outside Notation, and the next deploy creates it again. The new one doesn't cover the vectors that are already stored. Plan doesn't compare the type with Cloudflare, so it doesn't notice a metadata index that was deleted and created again with another type.
