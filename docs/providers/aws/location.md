# Amazon Location Service

Amazon Location Service provides maps, places and routes. An API key lets an app use them without AWS credentials.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                     | Manages                       | Status       |
| :------------------------ | :---------------------------- | :----------- |
| [`LocationKey`](#api-key) | An API key and what it allows | **Untested** |

Amazon Location is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-location")
```

Import the class from the path of the service, `@notation/aws/resources/location`.

## API key

This key lets one website load maps until the end of 2028:

```ts [infra/maps.ts]
import { LocationKey } from "@notation/aws/resources/location";

export const maps = new LocationKey("maps", {
  config: {
    KeyName: "shop-maps",
    Restrictions: {
      AllowActions: ["geo-maps:GetTile"],
      AllowResources: ["arn:aws:geo-maps:eu-west-1::provider/default"],
      AllowReferers: ["https://shop.example.com/*"],
    },
    ExpireTime: new Date("2028-12-31T00:00:00Z"),
  },
});
```

Set either `ExpireTime`, or `NoExpiry` to `true`. To switch between them, replace one with the other.

**Deploy doesn't return the value of the key**, because it's a secret. Copy it from the Amazon Location console. The output `KeyArn` is the ARN.

Everything except `KeyName` can change. Deploy fails if the name already exists. **AWS refuses a change of `Restrictions` or `ExpireTime` while the key was used in the last 7 days.** Make the change in the console then, and update your code to match.

### Delete a key

AWS deletes only a key that has been expired for more than 90 days. Until then, destroy fails. To delete the key sooner, set `ExpireTime` to a past date, then delete it in the console, which can skip the wait. A deleted key can't be restored, and apps that use it stop working.

## Permissions

Deploy needs `CreateKey`, `DescribeKey`, `UpdateKey`, `DeleteKey`, `TagResource` and `UntagResource` of `geo`. To create or change a key, it also needs the actions that the key allows.
