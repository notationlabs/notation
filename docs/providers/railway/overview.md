# Railway Overview

`@notation/railway` manages [Railway](https://railway.com) projects and the environments, variables, domains, TCP proxies, volumes and tokens that belong to them.

> **Every resource is Untested.** They only follow the documentation of Railway, so try them in a workspace that holds nothing important. Notation refuses a change that would replace one of them.

## Credentials

Deploy reads `RAILWAY_API_TOKEN`. Create a token for the workspace on [Railway's tokens page](https://railway.com/account/tokens).

```sh [Terminal]
read -rs RAILWAY_API_TOKEN && export RAILWAY_API_TOKEN
```

**Always deploy a stage with a token that sees the whole workspace.** Railway has no error that says that something doesn't exist. So Notation looks for a resource in the list of its workspace, project or service, and takes it for deleted if the list doesn't have it. If Railway refuses the list, the deploy fails.

## Add a variable and an address to a service

Create the service in Railway for now, because Notation can't manage services yet. Its ID is in the address of its page.

```ts [infra/web.ts]
import { networking, services } from "@notation/railway/resources";
import { sources } from "@notation/std/resources";

const service = {
  EnvironmentId: "<environment ID>",
  ServiceId: "<service ID>",
};

const apiKey = new sources.Env("env:api-key", {
  config: { key: "API_KEY" },
});

export const variable = new services.Variable("variable:api-key", {
  config: {
    ...service,
    ProjectId: "<project ID>",
    VariableName: "API_KEY",
    Value: apiKey.credentials.value,
  },
});

export const domain = new networking.ServiceDomain("domain:web", {
  config: { ...service, TargetPort: 8080 },
});
```

- **Existing variables** – Deploy refuses a variable that the service already has. Delete it in Railway first. This can also happen if a deploy lost the connection before Railway answered. Delete it in Railway then too, also if you have removed it from the config and deploy asks to check who owns it. Deploy overwrites a variable only if someone else creates it at the same moment.
- **Value** – State doesn't hold it. Deploy also doesn't notice if someone changes it in Railway.
- **Sealed variables** – Don't seal a variable that Notation manages. Railway's API doesn't return sealed variables, so deploy would write it again every time. Notation also can't see a sealed variable with the same name, and overwrites it.
- **`SkipDeploys`** – Railway deploys a service again when a variable changes. Set `SkipDeploys` to `true` to wait for the next deployment.

## Run a service

```ts [infra/service.ts]
import { buckets, networking, services } from "@notation/railway/resources";

const place = {
  ProjectId: "<project ID>",
  EnvironmentId: "<environment ID>",
};

export const files = new buckets.Bucket("bucket:files", {
  config: { ...place, BucketName: "files", Region: "ams" },
});

export const web = new services.Service("service:web", {
  config: {
    ProjectId: place.ProjectId,
    ServiceName: "web",
    Source: { image: "nginx:1.29" },
  },
});

export const domain = new networking.CustomDomain("domain:shop", {
  config: {
    ...place,
    ServiceId: web.outputRef("ServiceId"),
    Domain: "shop.example.com",
    TargetPort: 80,
  },
});
```

- **Service** – Railway creates it in every environment of the project, and `notation destroy` deletes it from all of them. With the `EnvironmentId` of a fork, Railway creates it only there. Deploy changes the image, repository or branch when the config changes, but doesn't notice if someone changes them in Railway. It also doesn't wait until the service runs. Notation can't set a service's credentials for a private registry, or its start command and other deploy settings.
- **Custom domain** – The output `Status` has the DNS records that you need to create. Railway routes traffic once they work.
- **Bucket** – A bucket belongs to one environment. Services take its keys from Railway's variables, so Notation never sees them. Deleting a bucket deletes its files, so Notation does that only if you allow it. Railway can restore it for 52 hours.
- **Changes that wait in Railway** – Notation refuses to create or delete a bucket while the environment has changes in Railway that aren't deployed yet. Deploy or discard them first.

## Create a project

```ts [infra/project.ts]
import { projects } from "@notation/railway/resources";

export const project = new projects.Project("project:shop", {
  config: { WorkspaceId: "<workspace ID>", ProjectName: "shop" },
});

export const staging = new projects.Environment("environment:staging", {
  config: {
    ProjectId: project.outputRef("ProjectId"),
    EnvironmentName: "staging",
  },
});

export const token = new projects.ProjectToken("token:ci", {
  config: {
    ProjectId: project.outputRef("ProjectId"),
    EnvironmentId: staging.outputRef("EnvironmentId"),
    ProjectTokenName: "ci",
  },
});
```

Railway also creates a first environment with the project. Its ID is the project's `PrimaryEnvironmentId`.

Another resource takes the token's value with `token.credentials.Value`. Notation refuses a change to a token. To get a new one, add a token with another ID, deploy, and remove the old one when nothing uses it any more.

**Don't move a project that Notation manages to another workspace.** Deploy looks for it in the workspace of the config, so it would take the project for deleted and create a second, empty one. The moved project keeps its data.

Notation deletes a project at once, without the 48 hours in which Railway could restore it.

If a deploy stops before Railway has answered, for example because of a lost connection, look for a project, an environment, a service, a bucket, a volume, a domain, a TCP proxy or a token that nobody uses before you deploy again. Otherwise the next deploy creates a second one.

## Resources

| Resource                   | Description                                                                                                                                                                                                                                                                         |
| :------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects.Project`         | Groups environments, services and volumes. Deleting it deletes them, so Notation does that only if you allow it                                                                                                                                                                     |
| `projects.Environment`     | A separate copy of a project's services, with its own variables. Only its name can change. It can't be ephemeral                                                                                                                                                                    |
| `projects.ProjectToken`    | A token for one environment of a project                                                                                                                                                                                                                                            |
| `services.Service`         | What runs from an image or a repository                                                                                                                                                                                                                                             |
| `services.Variable`        | A variable of a service in one environment. Notation can't manage the shared variables of an environment                                                                                                                                                                            |
| `networking.ServiceDomain` | A domain under Railway's own that leads to a service. Railway chooses the name, which is the output `Domain`. Notation can't change its port yet. Change it in Railway, and keep the old `TargetPort` in the config. A domain that deploy creates again gets the port in the config |
| `networking.CustomDomain`  | A domain of your own that leads to a service. Only its port can change                                                                                                                                                                                                              |
| `networking.TcpProxy`      | A public host and port that forward TCP traffic to a service. Railway chooses them, and they are the outputs `Domain` and `ProxyPort`. They only work after you deploy the service again in Railway                                                                                 |
| `buckets.Bucket`           | A bucket for files. Only its name can change                                                                                                                                                                                                                                        |
| `storage.Volume`           | A disk for a service. Railway chooses its name                                                                                                                                                                                                                                      |
