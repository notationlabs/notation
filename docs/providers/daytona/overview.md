# Daytona Overview

`@notation/daytona` manages [Daytona](https://www.daytona.io) sandboxes, and the snapshots, volumes, secrets, registries and warm pools that go with them. It uses version 0 of Daytona's API, whose dashboard is [app.daytona.io](https://app.daytona.io).

> **Every resource is Untested.** They only follow the documentation of Daytona, so try them in an organization that holds nothing important. Notation refuses a change that would replace one of them.

## Credentials

Deploy reads `DAYTONA_API_KEY`. Create the key in [the dashboard](https://app.daytona.io), with the permissions for the resources that you use.

```sh [Terminal]
read -rs DAYTONA_API_KEY && export DAYTONA_API_KEY
```

**Always deploy a stage with a key of the same organization.** A key belongs to one organization, and can't see what belongs to another:

- `notation deploy` would take everything for deleted and create it again, which costs money.
- `notation destroy` would report everything as deleted, although it still exists.

For most resources, Daytona doesn't document what it answers for one that doesn't exist. Notation expects the status 404. With any other answer, deploy fails after you have deleted the resource outside Notation.

## Sandboxes

Daytona bills a sandbox while it runs, and its disk while it is stopped.

```ts [infra/sandbox.ts]
import { sandboxes, secrets, volumes } from "@notation/daytona/resources";
import { sources } from "@notation/std/resources";

const githubToken = new sources.Env("env:github", {
  config: { key: "GITHUB_TOKEN" },
});

export const files = new volumes.Volume("volume:files", {
  config: { VolumeName: "files" },
});

export const github = new secrets.Secret("secret:github", {
  config: {
    SecretName: "github",
    Value: githubToken.credentials.value,
    Description: "Reads the repositories",
    Hosts: ["api.github.com"],
  },
});

export const agent = new sandboxes.Sandbox("sandbox:agent", {
  config: {
    SandboxName: "agent",
    AutoStopInterval: 30,
    AutoArchiveInterval: 10080,
    AutoDeleteInterval: -1,
    Volumes: [{ volumeId: files.outputRef("VolumeId"), mountPath: "/data" }],
    Secrets: [{ GITHUB_TOKEN: "github" }],
  },
  dependencies: { github },
});
```

The intervals are in minutes:

| Parameter             | Counts from                      | Special values                                                                   |
| :-------------------- | :------------------------------- | :------------------------------------------------------------------------------- |
| `AutoStopInterval`    | The last activity in the sandbox | `0` never stops it. Your own processes don't count as activity                   |
| `AutoArchiveInterval` | The stop                         | `0` means 30 days                                                                |
| `AutoDeleteInterval`  | The stop                         | `-1` never deletes it. **`0` deletes it with its files as soon as it stops**     |
| `TtlMinutes`          | The creation                     | `0` never deletes it. When the time is up, Daytona deletes it even while it runs |

- **A stopped sandbox stays stopped.** Deploy doesn't start it again. If Daytona has deleted it, the next deploy creates an empty one.
- **Changes** – Deploy can change the labels, `Public` and the three `Auto…` intervals. Everything else is fixed once the sandbox exists. To change it, make a sandbox with another resource ID.
- **Secrets** – Take a secret's `Value` and a registry's `Password` from `sources.Env`, as above, so that Notation keeps them out of state. State holds a value that you write into the config as text, including those in a sandbox's `Env`. Plans hide them. If you use a `sources.Env` in `Env`, set its `version` and keep it the same. Without it, every deploy counts the value as changed, and Notation refuses to change `Env`.
- **Container sandboxes only** – The intervals don't fit a sandbox that is a virtual machine, which pauses instead of stopping.

If a deploy stops before Daytona has answered, for example because of a lost connection, a timeout, an error of Daytona or Ctrl-C, look in the dashboard for a sandbox, a snapshot or a warm pool that nobody uses before you deploy again. Otherwise the next deploy can create a second one, which costs money, or fail because there is one already. The dashboard shows the sandboxes of a warm pool only with the filter **Warm pool**.

## Resources

| Resource              | Description                                                                                                                      |
| :-------------------- | :------------------------------------------------------------------------------------------------------------------------------- |
| `sandboxes.Sandbox`   | A sandbox that runs from a snapshot                                                                                              |
| `snapshots.Snapshot`  | A container image from which sandboxes start. Deploy waits until it is ready. Deleting it also deletes its warm pools            |
| `volumes.Volume`      | A disk that sandboxes can mount                                                                                                  |
| `secrets.Secret`      | A secret for the requests of sandboxes. `Hosts` limits where it can go. With an empty list, a sandbox can send it to any host    |
| `registries.Registry` | The credentials for a private container registry                                                                                 |
| `warmPools.WarmPool`  | Sandboxes of a snapshot that wait ready for use. They cost money while they wait. Daytona has to enable warm pools for you first |

### Snapshots and warm pools

- **An unused snapshot becomes inactive after 2 weeks.** New sandboxes can't use it then, and its warm pools aren't filled any more. Deploy doesn't notice this. Activate the snapshot in the dashboard.
- **Deploy doesn't wait for a warm pool to fill,** and doesn't notice if Daytona can't fill it, for example because of a quota. The list of warm pools in Daytona's API gives the reason as `errorReason`.

### API keys

Notation can't manage Daytona's API keys yet. A key sees only the keys that it created itself, so Notation couldn't tell a deleted key from one that it can't see.
