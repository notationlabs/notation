# Amazon Location Service

Amazon Location Service provides maps, places and routes. An API key lets an app use them without AWS credentials.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                          | Manages                                          | Status       |
| :------------------------------------------------------------- | :----------------------------------------------- | :----------- |
| [`LocationKey`](#api-key)                                      | An API key and what it allows                    | **Untested** |
| [`LocationTracker`](#tracker-and-geofences)                    | The positions of devices                         | **Untested** |
| [`LocationGeofenceCollection`](#tracker-and-geofences)         | A set of areas on the map                        | **Untested** |
| [`LocationTrackerConsumer`](#tracker-and-geofences)            | The link from a tracker to a geofence collection | **Untested** |
| [`LocationPlaceIndex`](#place-index-and-route-calculator)      | A search for places                              | **Untested** |
| [`LocationRouteCalculator`](#place-index-and-route-calculator) | A calculator of routes                           | **Untested** |

Amazon Location is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-location")
```

Import the classes from the path of the service, `@notation/aws/resources/location`.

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

## Tracker and geofences

A tracker stores the positions of devices. Link it to a geofence collection, and Amazon Location sends an event to EventBridge when a device enters or leaves one of the areas:

```ts [infra/vans.ts]
import {
  LocationGeofenceCollection,
  LocationTracker,
  LocationTrackerConsumer,
} from "@notation/aws/resources/location";

const tracker = new LocationTracker("vans", {
  config: { TrackerName: "shop-vans", PositionFiltering: "DistanceBased" },
});

const depots = new LocationGeofenceCollection("depots", {
  config: { CollectionName: "shop-depots" },
});

export const vansAtDepots = new LocationTrackerConsumer("vans-at-depots", {
  config: {
    TrackerName: tracker.outputRef("TrackerName"),
    ConsumerArn: depots.outputRef("CollectionArn").map((arn) => arn!),
  },
});
```

Deploy doesn't manage the geofences. Add them to the collection from your app.

| Parameter of the tracker        | Description                                                                                                                                         |
| :------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TrackerName`                   | Required, and can't change                                                                                                                          |
| `PositionFiltering`             | `"TimeBased"` by default, `"DistanceBased"` or `"AccuracyBased"`                                                                                    |
| `EventBridgeEnabled`            | Whether each new position also sends an event to EventBridge. Off by default                                                                        |
| `KmsKeyId`                      | A KMS key of your own, which can't change                                                                                                           |
| `KmsKeyEnableGeospatialQueries` | Whether you can search for devices in an area while `KmsKeyId` is set. AWS keeps the positions for this search outside the encryption with your key |
| `Description`, `Tags`           | Can change                                                                                                                                          |

A collection has `CollectionName`, `KmsKeyId`, `Description` and `Tags`. Deploy fails if the name of a tracker or a collection already exists.

**Destroying a tracker deletes its positions, and destroying a collection deletes its geofences.** AWS can't restore them.

A link has nothing that can change. Deploy refuses a link that already exists. If someone else makes the same link just before deploy does, deploy takes it over. A tracker can have 5 links.

## Place index and route calculator

These belong to the first version of the Places and Routes APIs. AWS recommends the second version, which needs no resource, unless you need data from Grab.

```ts [infra/places.ts]
import {
  LocationPlaceIndex,
  LocationRouteCalculator,
} from "@notation/aws/resources/location";

export const places = new LocationPlaceIndex("places", {
  config: {
    IndexName: "shop-places",
    DataSource: "Grab",
    DataSourceConfiguration: { IntendedUse: "SingleUse" },
  },
});

export const routes = new LocationRouteCalculator("routes", {
  config: { CalculatorName: "shop-routes", DataSource: "Grab" },
});
```

`DataSource` is `"Esri"`, `"Grab"` or `"Here"`, with exactly this case. It can't change, and neither can the name. Set `IntendedUse` to `"Storage"` if you keep the results. AWS doesn't allow Esri for tracking or routing the vehicles or workers of a business.

Leave out `PricingPlan` and `PricingPlanDataSource` in all these resources. AWS no longer uses them.

## Permissions

Deploy needs these permissions of `geo`, and `TagResource` and `UntagResource` for every resource except a link:

| Resource            | Permissions                                                                                                           |
| :------------------ | :-------------------------------------------------------------------------------------------------------------------- |
| API key             | `CreateKey`, `DescribeKey`, `UpdateKey`, `DeleteKey`. To create or change a key, also the actions that the key allows |
| Tracker             | `CreateTracker`, `DescribeTracker`, `UpdateTracker`, `DeleteTracker`                                                  |
| Geofence collection | `CreateGeofenceCollection`, `DescribeGeofenceCollection`, `UpdateGeofenceCollection`, `DeleteGeofenceCollection`      |
| Link                | `AssociateTrackerConsumer`, `ListTrackerConsumers`, `DisassociateTrackerConsumer`                                     |
| Place index         | `CreatePlaceIndex`, `DescribePlaceIndex`, `UpdatePlaceIndex`, `DeletePlaceIndex`                                      |
| Route calculator    | `CreateRouteCalculator`, `DescribeRouteCalculator`, `UpdateRouteCalculator`, `DeleteRouteCalculator`                  |

To use a KMS key of your own, deploy also needs `kms:CreateGrant` and `kms:DescribeKey` on the key.
