# E2B Overview

`@notation/e2b` manages [E2B](https://e2b.dev) sandboxes, which are isolated Linux machines for code and agents, and the volumes, secrets and webhooks that go with them.

> **Every resource is Untested.** They only follow the documentation of E2B, so try them with a team that holds nothing important. Notation refuses a change that would replace one of them.

## Credentials

Deploy reads `E2B_API_KEY`. Create the key in the E2B dashboard.

```sh [Terminal]
read -rs E2B_API_KEY && export E2B_API_KEY
```

**Always deploy a stage with a key of the same project.** E2B used to call projects teams, and a workspace can have several. A key sees only its own project, so E2B answers that everything of another project doesn't exist:

- `notation deploy` takes everything for deleted and creates it again, which costs money.
- `notation destroy` reports everything as deleted, although it still exists.

## Sandboxes

E2B bills a sandbox while it runs. It expires after `Timeout` seconds, for which your E2B plan sets a maximum.

```ts [infra/sandbox.ts]
import { sandboxes } from "@notation/e2b/resources";

export const agent = new sandboxes.Sandbox("sandbox:agent", {
  config: {
    TemplateID: "base",
    Timeout: 3600,
    AutoPause: true,
    AllowPublicTraffic: false,
  },
});
```

- **Set `AutoPause: true` for a sandbox that should last.** It then pauses when it expires, and keeps its files and memory. Without it, E2B deletes the sandbox, and the next deploy creates an empty one.
- **A paused sandbox stays paused.** Deploy doesn't resume it. E2B deletes it after `PausedRetentionSeconds` if you set that.
- **Always set `AllowPublicTraffic`.** With `true`, anyone who knows a URL of the sandbox can reach its services. With `false`, a request needs the sandbox's traffic token, which Notation doesn't return. If you leave it out, a setting of your project decides, and that can be `true`.
- **Changes** – Deploy can change `PausedRetentionSeconds`, and `Timeout` while the sandbox runs. A new `Timeout` counts from the moment of the deploy. Everything else is fixed once the sandbox exists. To change it, make a sandbox with another resource ID.
- **Changes outside Notation** – Deploy notices only a change of `PausedRetentionSeconds`, and a sandbox that is gone.

If a deploy stops before E2B has answered, for example because of a lost connection, a timeout, an error of E2B or Ctrl-C, look in the dashboard for a sandbox or a webhook that you don't expect before you deploy again. Otherwise the next deploy creates a second one. Two sandboxes cost money, and with two webhooks every event arrives twice. A volume or secret that is left over makes the next deploy fail until you delete it.

## Secrets

E2B adds a secret to the HTTPS requests that a sandbox sends to certain hosts, so the code in the sandbox never sees it. `Rules` names the host and the header:

```ts [infra/secret.ts]
import { sandboxes, secrets } from "@notation/e2b/resources";
import { sources } from "@notation/std/resources";

const githubToken = new sources.Env("env:github", {
  config: { key: "GITHUB_TOKEN" },
});

export const github = new secrets.Secret("secret:github", {
  config: { SecretName: "github", Value: githubToken.credentials.value },
});

export const reader = new sandboxes.Sandbox("sandbox:reader", {
  config: {
    TemplateID: "base",
    Timeout: 3600,
    AllowPublicTraffic: false,
    AllowOut: ["api.github.com"],
    DenyOut: ["0.0.0.0/0"],
    Rules: {
      "api.github.com": [
        {
          transform: {
            headers: { Authorization: "Bearer ${e2b.secrets.github}" },
          },
        },
      ],
    },
  },
  dependencies: { github },
});
```

- `${e2b.secrets.github}` stands for the secret with the name `github`. It works only in `Rules`, not in `EnvVars`.
- Every process in the sandbox that sends a request to the host uses the secret, so name only hosts that you trust.
- If a secret with that name doesn't exist, E2B sends the request without the header and reports no error.
- E2B answers for the host with its own certificate. Node.js and Python Requests may refuse it until you follow [E2B's guide on certificates](https://docs.e2b.dev/network/internet-access#tls-certificates).
- **Take `Value` from `sources.Env`,** as above, so that Notation keeps it out of state. Do the same with the `SignatureSecret` of a webhook. State holds a secret that you write into the config as text, including one in `EnvVars` or `Rules`. Plans hide all of them.
- **Set `version` on a `sources.Env` that you use in `EnvVars`,** and keep it the same. Without it, every deploy counts the value as changed, and Notation refuses to change `EnvVars`.

## Volumes

Volumes are in private beta, so E2B has to enable them for you first.

```ts [infra/volume.ts]
import { sandboxes, volumes } from "@notation/e2b/resources";

export const files = new volumes.Volume("volume:files", {
  config: { VolumeName: "files" },
});

export const worker = new sandboxes.Sandbox("sandbox:worker", {
  config: {
    TemplateID: "base",
    Timeout: 3600,
    AllowPublicTraffic: false,
    VolumeMounts: [{ name: files.outputRef("VolumeName"), path: "/data" }],
  },
});
```

**E2B deletes a volume even while a sandbox uses it.** The sandbox can then get errors, and a paused one might not resume. Always take the name from the volume, as above, so that Notation deletes the sandbox first. Notation doesn't know of sandboxes that were made elsewhere.

## Resources

| Resource            | Description                                                                                            |
| :------------------ | :----------------------------------------------------------------------------------------------------- |
| `sandboxes.Sandbox` | A sandbox that runs from a template                                                                    |
| `volumes.Volume`    | A disk that sandboxes can mount. The credential `Token` gives access to its files                      |
| `secrets.Secret`    | A secret for the requests of sandboxes. Its name must be new in the project                            |
| `webhooks.Webhook`  | A URL that E2B calls when a sandbox starts, stops or changes. `SignatureSecret` signs what it receives |
