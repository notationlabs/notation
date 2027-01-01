# Waiting Rooms

A Cloudflare waiting room limits how many visitors use a page at the same time. The other visitors see a queue, and Cloudflare lets them in when there is space. An event changes the settings of a room for a while, such as during a sale.

> **These resources are Untested.** Waiting rooms need a Business or Enterprise plan, which Notation's test account doesn't have, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`WaitingRoom`](#waiting-room) | The queue in front of a page | **Untested** |
| [`WaitingRoomEvent`](#event) | Other settings for a room during a period | **Untested** |

Notation doesn't manage the rules of a room, or the settings of a zone for all its rooms. Deploying these resources requires a `CLOUDFLARE_API_TOKEN` with the **Waiting Rooms Write** permission on the zone (see [Cloudflare Overview](./overview.md)).

## Waiting room

Declare a room with `waitingRooms.WaitingRoom` from `@notation/cloudflare/resources`. This room protects the checkout of a shop:

```ts [infra/checkout.ts]
import { waitingRooms } from "@notation/cloudflare/resources";

const ZoneId = "<zone ID>";

export const checkout = new waitingRooms.WaitingRoom("room:checkout", {
  config: {
    ZoneId,
    WaitingRoomName: "checkout",
    Host: "shop.example.com",
    Path: "/checkout", // ← also covers the paths below it
    TotalActiveUsers: 1000,
    NewUsersPerMinute: 500,
  },
});
```

`NewUsersPerMinute` can't be more than `TotalActiveUsers`. Use a value above 200 for both, because Cloudflare's pages disagree on whether 200 itself is allowed.

The name must be unique, and a hostname and path can belong to a single room. Cloudflare refuses a room that uses the same ones.

Deploy changes everything except `ZoneId` in place. **A change affects the visitors who are in the queue**, and their waiting time can change.

- Deploy sends the whole configuration. A parameter that you remove from your code goes back to its default. An update also resets `AdditionalRoutes` and `CookieAttributes` that someone set outside Notation, if your code leaves them out.
- Set both members of `CookieAttributes`, and both members of each route in `AdditionalRoutes`. Cloudflare can fill in a missing member, and each deploy would then show a change.
- To send all visitors to your server without a queue, set `Suspended: true`. To keep all new visitors in the queue, set `QueueAll: true`.

> **Deleting a room removes its queue, so all waiting visitors can reach your server at once.** Cloudflare doesn't document what happens to its events and rules, so expect to lose them. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

## Event

An event needs the Waiting Room Advanced add-on. This event lets fewer visitors in during a sale:

```ts [infra/checkout.ts]
export const sale = new waitingRooms.WaitingRoomEvent("event:sale", {
  config: {
    ZoneId,
    WaitingRoomId: checkout.outputRef("WaitingRoomId"),
    EventName: "winter-sale",
    PrequeueStartTime: "2027-11-26T07:45:00Z",
    EventStartTime: "2027-11-26T08:00:00Z",
    EventEndTime: "2027-11-26T20:00:00Z",
    ShuffleAtEventStart: true, // ← gives early visitors a random place
    TotalActiveUsers: 600,
    NewUsersPerMinute: 300,
  },
});
```

From `PrequeueStartTime`, every new visitor waits. It must be at least 5 minutes before the start, and the start at least 1 minute before the end. A parameter that you leave out, or set to `null`, uses the value of the room.

- Set `TotalActiveUsers` and `NewUsersPerMinute` together.
- `ShuffleAtEventStart` needs a `PrequeueStartTime`.
- Events of a room can't overlap, and a room can have 5 of them. Remove the ones that are over.

Deploy changes everything except `ZoneId` and `WaitingRoomId` in place. Cloudflare may return a time in another format than the one you wrote. If each deploy shows a change of a time, write the time as Cloudflare returns it.

## Interrupted deploys

If a deploy stops while it creates a room or an event, the next deploy tries to create it again. Cloudflare refuses the same name. Check that the interrupted deploy made the room or event, delete it in Cloudflare and deploy again. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`waitingRooms.WaitingRoom` outputs `WaitingRoomId`. Parameters marked with * need the Advanced add-on:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required, immutable ID of the zone |
| `WaitingRoomName` | Required, unique name of letters, digits, hyphens and underscores |
| `Host` | Required hostname in the zone, without a wildcard |
| `Path` | Path, without a wildcard or a query. Defaults to `"/"` |
| `TotalActiveUsers` | Required number of visitors at the same time |
| `NewUsersPerMinute` | Required number of visitors to let in per minute |
| `AdditionalRoutes`* | List of other `{ host, path }` that share the room. Needs a `CookieSuffix` |
| `CookieSuffix` | Ending of the cookie's name. Defaults to `""` |
| `CookieAttributes` | `{ samesite, secure }`. Both default to `"auto"` |
| `SessionDuration` | Minutes that a visitor can stay, 1 to 30. Defaults to `5` |
| `DisableSessionRenewal`* | Whether a request doesn't extend the session. Defaults to `false` |
| `QueueingMethod` | `"fifo"`, `"random"`*, `"passthrough"`* or `"reject"`*. Defaults to `"fifo"` |
| `QueueingStatusCode` | `200`, `202` or `429`. Defaults to `200` |
| `QueueAll` | Whether all new visitors wait. Defaults to `false` |
| `Suspended` | Whether visitors skip the room. Defaults to `false` |
| `DefaultTemplateLanguage` | Language of the default page. Defaults to `"en-US"` |
| `CustomPageHtml`* | Your own page. Defaults to `""` |
| `JsonResponseEnabled`* | Whether clients can get the queue as JSON. Defaults to `false` |
| `EnabledOriginCommands`* | `["revoke"]` lets your server end a session. Defaults to `[]` |
| `TurnstileMode` | `"off"`, `"invisible"`, `"visible_non_interactive"`* or `"visible_managed"`*. Defaults to `"invisible"` |
| `TurnstileAction` | What to do with a bot, `"log"` or `"infinite_queue"`*. Defaults to `"log"` |
| `Description` | Note. Defaults to `""` |

`waitingRooms.WaitingRoomEvent` outputs `EventId`:

| Parameter | Description |
| :--- | :--- |
| `ZoneId`, `WaitingRoomId` | Required, immutable IDs of the zone and the room |
| `EventName` | Required name of letters, digits, hyphens and underscores, unique in the room |
| `EventStartTime`, `EventEndTime` | Required ISO 8601 times |
| `PrequeueStartTime` | ISO 8601 time from which all visitors wait |
| `ShuffleAtEventStart` | Whether waiting visitors get a random place at the start. Defaults to `false` |
| `Suspended` | Whether the event is off. Defaults to `false` |
| `Description` | Note. Defaults to `""` |
| `TotalActiveUsers`, `NewUsersPerMinute`, `SessionDuration`, `DisableSessionRenewal`, `QueueingMethod`, `CustomPageHtml`, `TurnstileMode`, `TurnstileAction` | Settings that replace those of the room during the event |
