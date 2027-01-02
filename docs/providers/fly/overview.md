# Fly.io Overview

`@notation/fly` manages [Fly.io](https://fly.io) apps and the Machines, volumes, secrets, addresses, certificates and Postgres clusters that belong to them.

> **Every resource is Untested.** They only follow the documentation of Fly.io, so try them in an organization that holds nothing important. Notation refuses a change that would replace one of them.

## Credentials

Deploy reads `FLY_API_TOKEN`. Create a token for the organization with `fly tokens create org`.

```sh [Terminal]
read -rs FLY_API_TOKEN && export FLY_API_TOKEN
```

**Always deploy a stage with a token of the same organization.** Fly.io doesn't document whether it answers 404 only for something that doesn't exist, or also for something that the token can't see. So Notation handles a 404 in two ways:

- **Machines, volumes and certificates** – Deploy takes them for deleted only if the token can see their app. Otherwise it fails. If you deleted the app outside Notation, create an app with the same name in Fly.io, and deploy again.
- **Apps** – Deploy takes an app for deleted. With a token of another organization, `notation destroy` could then report an app as deleted although it still exists.

## Run a Machine

Fly.io bills a Machine while it runs, and the disk of a Machine and a volume for as long as they exist.

```ts [infra/web.ts]
import { apps, machines } from "@notation/fly/resources";

export const app = new apps.App("app:web", {
  config: { AppName: "example-web", OrgSlug: "personal" },
});

export const address = new apps.IpAssignment("ip:web", {
  config: { AppName: app.outputRef("AppName"), Type: "shared_v4" },
});

export const web = new machines.Machine("machine:web", {
  config: {
    AppName: app.outputRef("AppName"),
    Region: "ams",
    Config: {
      image: "nginx:1.29",
      guest: { cpu_kind: "shared", cpus: 1, memory_mb: 256 },
      services: [
        {
          internal_port: 80,
          protocol: "tcp",
          ports: [{ port: 443, handlers: ["tls", "http"] }],
        },
      ],
    },
  },
});
```

- **Config** – The members have the names of the [Machines API](https://fly.io/docs/machines/api/machines-resource/). A change updates the Machine, which restarts it if it runs. A stopped Machine stays stopped.
- **Updates** – Deploy can't yet confirm that an update worked, because a Machine can briefly report `stopped` before it starts or fails. Check it with `fly machine status`.
- **`SkipLaunch`** – Creates the Machine without starting it. If you remove `SkipLaunch` later, the Machine still doesn't start. Use `fly machine start`. While `SkipLaunch` is set, every change leaves the Machine stopped, even if it was running.
- **Changes outside Notation** – Deploy doesn't see them in `Config`, because Fly.io adds settings of its own to what it returns. The next change that you make to `Config` overwrites them.
- **Secrets** – Use `secrets.Secret`. Notation hides the values of `env`, `files` and headers in plans and state, but everyone who can read the Machine at Fly.io sees them. Don't write a secret anywhere else in `Config`, such as in a command or `metadata`. Take the Machine's `AppName` from the secret, for example `AppName: password.outputRef("AppName")`. Otherwise deploy might create the Machine first, and it runs without the secret. This orders only that one secret. Create any others in an earlier deploy.
- **Delete** – Notation deletes a Machine even while it runs.

If a deploy stops before Fly.io has answered, for example because of a lost connection, a timeout, an error of Fly.io or Ctrl-C, look for a Machine, a volume, an address or a Postgres cluster that nobody uses before you deploy again. Otherwise the next deploy creates a second one, and both can cost money. `fly machine list`, `fly volumes list`, `fly ips list` and `fly mpg list` show them.

## Resources

| Resource               | Description                                                                                                                                                                                |
| :--------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps.App`             | Groups Machines, volumes, secrets, addresses and certificates. Deleting it deletes them, so Notation does that only if you allow it. A Postgres cluster stays                              |
| `apps.IpAssignment`    | An address of an app. Every type except `egress_pair`                                                                                                                                      |
| `apps.AcmeCertificate` | A certificate that Fly.io issues for a hostname. Deploy doesn't wait for it, because you may have to change DNS. Deleting it also deletes a certificate that was uploaded for the hostname |
| `machines.Machine`     | A virtual machine that runs a container image                                                                                                                                              |
| `volumes.Volume`       | A disk for a Machine. It can grow but not shrink, and can't be a copy of another volume. The Machine may need a restart before it can use the added space                                  |
| `secrets.Secret`       | A secret that an app's Machines get as an environment variable. Machines get a new value only when they are updated                                                                        |
| `postgres.Cluster`     | A Managed Postgres cluster                                                                                                                                                                 |
| `postgres.Database`    | A database in a cluster                                                                                                                                                                    |
