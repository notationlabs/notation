# boat Overview

`@notation/boat` manages [boat](https://docs.boat.dev) sandboxes, which are Linux machines with root access, SSH, Docker and public URLs.

> **Every resource is Untested.** They only follow the documentation of boat, so try them with an account that holds nothing important. Notation refuses a change that would replace one of them.

## Credentials

Deploy reads `BOAT_API_KEY`. Create the key in the boat dashboard.

```sh [Terminal]
read -rs BOAT_API_KEY && export BOAT_API_KEY
```

**Always deploy a stage with a key of the same account and the same active organization.** boat answers that a sandbox or snapshot doesn't exist if the key can't see it. With another account:

- `notation deploy` takes everything for deleted and creates it again, which costs money.
- `notation destroy` reports everything as deleted, although it still runs.

Notation can't show which account the key belongs to. Don't use a key that is limited to certain sandboxes, because boat refuses it for all others.

## Sandboxes

boat bills a sandbox per second while it runs. It stops by itself after `TtlSeconds`, which can be at most 2,592,000, or 30 days. boat can move that time while an agent works in the sandbox. Notation can't make a sandbox that never stops yet.

```ts [infra/sandbox.ts]
import { sandboxes } from "@notation/boat/resources";

export const builder = new sandboxes.Sandbox("sandbox:builder", {
  config: { SandboxName: "builder", TtlSeconds: 3600 },
});
```

Deploy waits until the sandbox has started. A change of the name, the labels or `TtlSeconds` updates it in place. The other parameters are fixed once the sandbox exists. To change one, make a sandbox with another resource ID.

- **Every update starts the time again.** If you change only a label on day 29 of 30, the sandbox runs for up to 30 more days.
- **A stopped sandbox stays stopped.** Deploy doesn't start it again. boat keeps its disk for a limited time, so save what you need in a snapshot.
- **Files, a setup script and ports** can't be set on the sandbox, because deploy couldn't tell whether they failed. Use `HostedPort` for a port, and a saved snapshot for the rest.
- **`Environment`** can run setup scripts of its repositories. This also applies to the default environment, which boat uses if you set none. Deploy can't tell whether these scripts failed, so check them in the sandbox.
- **`From`** takes the name of a saved snapshot, and no share code. A share code is a secret, and Notation would write it to state as text.

If a deploy stops before boat has answered, for example because of a lost connection, a timeout, an error of boat or Ctrl-C, look in the dashboard for a sandbox that nobody uses before you deploy again. Otherwise the next deploy creates a second one, and both cost money.

## Ports

`HostedPort` gives a port of a sandbox a URL, which is in the boat dashboard. Notation doesn't return it, because the URL of a private port contains a secret.

- Deploy doesn't notice if someone else changes `Public`, so check in boat that a private port is still private.
- Ports 6080 and 8190 belong to boat and don't work here.
- If someone else hosts the same port while deploy creates it, deploy can take over that port and change its settings.

## Saved snapshots

The name identifies a saved snapshot, and saving with a name that exists replaces the saved disk. Deploy checks the name first. But if someone else saves with that name in the same moment, one of the two disks is lost.

Saved snapshots and webhooks need a plan that includes them, and extra snapshots cost money. See [boat's documentation](https://docs.boat.dev).

## Resources

| Resource                  | Description                                                                                  |
| :------------------------ | :------------------------------------------------------------------------------------------- |
| `sandboxes.Sandbox`       | A machine with its own disk                                                                  |
| `sandboxes.HostedPort`    | A URL for a port of a sandbox                                                                |
| `snapshots.SavedSnapshot` | The saved disk of a sandbox, from which others can start                                     |
| `snapshots.SnapshotShare` | A code that lets others start from a saved snapshot. Its value is the credential `ShareCode` |
| `webhooks.Webhook`        | A URL that boat calls when something happens. Its signing secret is the credential `Secret`  |
