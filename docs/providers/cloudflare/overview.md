# Cloudflare Overview

`@notation/cloudflare` deploys Cloudflare Workers, Durable Objects, Containers, Workflows, Queues, KV, D1, R2 and [other Cloudflare resources](#low-level-resource-namespaces) in TypeScript. High-level declarations infer `env` types and wire cross-resource bindings automatically.

## Before you start

The steps on this page deploy a Worker, a KV namespace and an R2 bucket from an empty folder. To deploy to AWS instead, follow the [Quickstart](../../core/quickstart.md).

| Prerequisite | Requirement |
| :--- | :--- |
| Node.js | Version `>=22.13` |
| Git | The [state store](#reference-managed-state) setup uses Git to check that `.env` is ignored |
| `workers.dev` subdomain | Open **Workers & Pages** in the Cloudflare dashboard and look for **Your subdomain**. The state store and the Worker use it for their URLs, and Notation doesn't create it |
| R2 subscription | Open **Storage & databases > R2 > Overview** and [complete the checkout](https://developers.cloudflare.com/r2/get-started/). You only need it for R2 buckets, such as the one in this example |
| API token | See [Credentials](#credentials) |

## Credentials

Every Cloudflare `plan`, `deploy`, and `destroy` operation reads `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. [Create an API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) for the account with the permissions of the resources that you deploy:

| Account permission | Needed for |
| :--- | :--- |
| `Workers Scripts: Edit` | The managed state store, Workers, Durable Objects, Workflows and `workers.dev` URLs |
| `Workers KV Storage: Edit` | KV namespaces and values |
| `Workers R2 Storage: Edit` | R2 buckets |

The example on this page needs all three. A [Workers route](./workers.md#routes) also needs a permission for its zone. Other services need more permissions, which their pages list.

Export both variables before running Notation commands:

```sh [Terminal]
export CLOUDFLARE_API_TOKEN="your-cloudflare-api-token"
export CLOUDFLARE_ACCOUNT_ID="your-cloudflare-account-id"
```

### Account binding

`DNSRecord` and `WorkersRoute` use a zone ID. Notation records the account ID for account resources and uses it for updates and deletes. If you change `CLOUDFLARE_ACCOUNT_ID`, Notation refuses to replace an existing resource in the original account if the replacement would lose data or disrupt the service, such as a `WorkerScript`, a `D1Database` or a `Tunnel`.

## Quickstart

Create a folder with a Git repository:

```sh [Terminal]
mkdir orders-app
cd orders-app
git init
```

### Project setup

Add the files that set up the project:

::code-group

```json [package.json]
{
  "private": true,
  "type": "module",
  "scripts": {
    "notation": "notation",
    "typecheck": "tsc --noEmit"
  }
}
```

```json [tsconfig.json]
{
  "compilerOptions": {
    "strict": true,
    "noEmit": true,
    "target": "esnext",
    "module": "esnext",
    "moduleResolution": "bundler",
    "lib": ["esnext"],
    "types": ["@cloudflare/workers-types"],
    "skipLibCheck": true
  }
}
```

```text [.gitignore]
node_modules/
dist/
.env
```

```yaml [pnpm-workspace.yaml]
# Only for pnpm 11 and later.
allowBuilds:
  esbuild: false
```

::

Leave out `pnpm-workspace.yaml` unless you use pnpm 11 or later. Without the file, pnpm 11 stops with `ERR_PNPM_IGNORED_BUILDS`, because it needs a decision about esbuild's install script. Notation doesn't need the script, so `false` is enough. npm may print a warning about the same script, which you can ignore.

Install the packages:

```sh [Terminal]
@pm.add("@notation/core @notation/cloudflare @notation/resource @notation/std")
@pm.dev("@notation/cli @cloudflare/workers-types typescript")
```

### Application

Add an R2 bucket, a KV namespace, and a colocated `$worker` that reads both from typed `env`:

::code-group

```ts [runtime/orders.ts]
import { $worker, json, type WorkerHandler } from "@notation/cloudflare/workers";
import { ordersCache, receiptsBucket } from "../infra/storage";

export const ordersWorker = $worker({
  id: "orders",
  compatibilityDate: "2026-10-12",
  bindings: () => ({
    RECEIPTS: receiptsBucket,
    CACHE: ordersCache,
    CONFIG: json({ maxItems: 50 }),
  }),
});

export default {
  async fetch(request, env) {
    const orderId = new URL(request.url).searchParams.get("id") ?? "latest";
    const cached = await env.CACHE.get(orderId);
    const receipt = await env.RECEIPTS.get(`${orderId}.json`);
    return Response.json({ orderId, cached, hasReceipt: receipt !== null, maxItems: env.CONFIG.maxItems });
  },
} satisfies WorkerHandler<typeof ordersWorker>;
```

```ts [infra/storage.ts]
import { deployment } from "@notation/core";
import { kv, r2 } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const receiptsBucket = new r2.R2Bucket("bucket:receipts", {
  config: {
    BucketName: `${app}--${stage}--orders-receipts`,
    Jurisdiction: "default",
    StorageClass: "Standard",
  },
});

export const ordersCache = new kv.KVNamespace("kv:orders", {
  config: { Title: `${app}--${stage}--orders-cache` },
});
```

```ts [notation.config.ts]
import * as cloudflare from "@notation/cloudflare/services";
import { defineConfig } from "@notation/core/config";
import { secrets } from "@notation/std/stateless";

export default defineConfig({
  app: "orders-app",
  entry: "infra/storage.ts",
  state: cloudflare.stateStore({
    name: "orders-state",
    token: new secrets.Dotenv("state-token", {
      config: { path: ".env", key: "NOTATION_STATE_TOKEN" },
    }),
  }),
  defaultStage: "dev",
});
```

::

`WorkerHandler<typeof ordersWorker>` derives `env.RECEIPTS` as `R2Bucket`, `env.CACHE` as `KVNamespace`, and `env.CONFIG` as `{ maxItems: number }`. Prefix explicit `BucketName` and `Title` values with `${app}--${stage}--` from `deployment()` whenever multiple stages share an account.

Check the types and build the project. These commands don't contact Cloudflare:

```sh [Terminal]
@pm.run("typecheck")
@pm.run("notation", "compile")
```

### First deploy

Deploy the `dev` stage to Cloudflare:

```sh [Terminal]
@pm.run("notation", "deploy")
```

The first deploy also creates the [state store](#reference-managed-state), a separate Worker called `orders-state`. Notation asks before it connects to the store or creates it, so answer `y`. It then saves the store's token in `.env` and its URL in `notation.config.ts`. Commit the config, and keep `.env` private.

### Call the Worker

Notation adds a random ending to the Worker's name, so look the name up in the dashboard:

```sh [Terminal]
@pm.run("notation", "dashboard")
```

Open `http://localhost:6682`, select `cloudflare:worker:orders`, and copy the **Script name**. Press `Ctrl+C` when finished. Then call the Worker with that name and your account's `workers.dev` subdomain:

```sh [Terminal]
curl "https://<script-name>.<your-subdomain>.workers.dev/?id=1"
```

The KV namespace and the bucket are empty, so the Worker returns `{"orderId":"1","cached":null,"hasReceipt":false,"maxItems":50}`.

### Delete the stage

The `orders` Worker is public. Anyone who has its URL can call it until you delete the stage:

```sh [Terminal]
@pm.run("notation", "destroy --stage dev")
```

`destroy` deletes the Worker, the KV namespace and the R2 bucket, and leaves `orders-state` running, because other stages can share it. To finish cleaning up, delete the `orders-state` Worker in Cloudflare once no stage needs its data.

## Reference

### Subpath exports

`@notation/cloudflare` has no root `.` export. Import from these subpaths:

| Export | Description |
| :--- | :--- |
| `@notation/cloudflare/workers` | Worker and Durable Object declarations, binding helpers, and handler types |
| `@notation/cloudflare/kv` | Schema-validated JSON documents for Workers KV |
| `@notation/cloudflare/resources` | Low-level Cloudflare resource classes, in a namespace for each service |
| `@notation/cloudflare/services` | Managed `stateStore` for project config |
| `@notation/cloudflare/stateless` | Stateless KV, Worker, and `stateCoordinator` resources for stateless deployments |

Infra-only constructs (`worker()`, `WorkerGroup`, `addBindings()`) throw if called inside Worker runtime code.

### Managed state

The first deploy creates `orders-state` separately from the application Worker. Commit the [store URL](../../core/state.md#remote-state-managed-cloudflare-store) in `notation.config.ts` and share the [state token](../../core/state.md#remote-state-state-token) privately with teammates and CI.

### Stateless deployments

Use `@notation/cloudflare/stateless` for stateless deployments (see [State](../../core/state.md#stateless-deployments)). The subpath exports [Stateless KV](./kv.md#stateless-kv), [Stateless Workers](./workers.md#stateless-workers), and [State coordinator](./workers.md#state-coordinator).

Stateless Cloudflare deployments take no deployment lock and leave live resources in Cloudflare when you remove them from code. Run one deployment at a time against the same resources, include the stage in explicit names when stages share an account, and delete retired resources directly in Cloudflare.

### Low-level resource namespaces

Import `@notation/cloudflare/resources` to instantiate Cloudflare resources directly in `infra/`:

| Namespace | Resources |
| :--- | :--- |
| `access` | `AccessApplication`, `AccessApplicationCa`, `AccessApplicationPolicy`, `AccessCertificate`, `AccessGroup`, `AccessIdpFederationGrant`, `AccessPolicy`, `AccessTag`, `AccessUserPopulation` |
| `accounts` | `AccountOauthClient`, `AccountResourceGroup`, `AccountUserGroupMember` |
| `addressing` | `AddressingRegionalHostname`, `AddressingServiceBinding` |
| `aiGateway` | `AiGateway`, `AiGatewayCustomDomain`, `AiGatewayCustomProvider`, `AiGatewayCustomProviderCost`, `AiGatewayDataset`, `AiGatewayModelAlias`, `AiGatewayPolicy` |
| `aiSearch` | `AiSearchNamespace`, `AiSearchToken` |
| `apiShield` | `ApiShieldTokenRule` |
| `artifacts` | `ArtifactsNamespace`, `ArtifactsRepository` |
| `cloudforceOne` | `CloudforceOneSkill` |
| `containers` | `ContainerApplication`, `ContainerImage`, `ContainerRegistry` |
| `customPages` | `CustomPagesAccountAsset`, `CustomPagesZoneAsset` |
| `d1` | `D1Database`, `D1DatabaseTags` |
| `dataLocalization` | `DataLocalizationPrefixBinding` |
| `devices` | `DevicesDeploymentGroup`, `DevicesIpProfile`, `DevicesManagedNetwork`, `DevicesPostureRule`, `DevicesTunnelHostname`, `DevicesWarpSubnet` |
| `digitalExperience` | `DigitalExperienceRule`, `DigitalExperienceTest` |
| `dlp` | `DLPCustomPromptTopic`, `DLPDataClass`, `DLPDataTag`, `DLPEmailRule`, `DLPProximityWordValidator`, `DLPSensitivityLevel`, `DLPWorkerValidator` |
| `dns` | `DNSInternalView`, `DNSRecord` |
| `dnsFirewall` | `DnsFirewallCluster` |
| `emailRouting` | `EmailRoutingRule` |
| `emailSecurity` | `EmailSecurityAllowPolicy`, `EmailSecurityBlockedSender`, `EmailSecurityContentPolicy`, `EmailSecurityDomain`, `EmailSecuritySendingDomainRestriction`, `EmailSecurityTrustedDomain`, `EmailSecurityUrlIgnorePattern` |
| `firewall` | `FirewallAccountAccessRule`, `FirewallUserAccessRule`, `FirewallUserAgentRule`, `FirewallZoneLockdown` |
| `flagship` | `FlagshipApp`, `FlagshipFlag` |
| `gateway` | `GatewayList`, `GatewayPacFile`, `GatewayProxyEndpoint`, `GatewayTrafficProfile` |
| `hyperdrive` | `HyperdriveConfig` |
| `images` | `ImagesVariant` |
| `infrastructureTargets` | `InfrastructureTarget` |
| `intel` | `IntelSinkholeIngress` |
| `kv` | `KVNamespace`, `KVValue`, `KVJsonValue` |
| `lists` | `RulesList` |
| `loadBalancers` | `AccountLoadBalancer`, `LoadBalancer`, `LoadBalancerMonitor`, `UserLoadBalancerMonitor` |
| `magicTransit` | `MagicTransitBgpFilterProfile`, `MagicTransitCf1Site`, `MagicTransitCf1SiteRamp`, `MagicTransitDnsProtectionRule`, `MagicTransitEndpointHealthCheck`, `MagicTransitRedundancyGroup`, `MagicTransitSiteAcl`, `MagicTransitSiteNetflowConfig`, `MagicTransitSite`, `MagicTransitSynProtectionFilter`, `MagicTransitSynProtectionRule`, `MagicTransitTcpFlowProtectionFilter`, `MagicTransitTcpFlowProtectionRule`, `MagicTransitTcpProtectionAllowlistPrefix`, `MagicTransitTcpProtectionPrefix` |
| `moq` | `MoqRelay` |
| `notifications` | `NotificationsWebhook` |
| `observability` | `ObservabilityIssueAutomation` |
| `pageRules` | `PageRule` |
| `pageShield` | `PageShieldPolicy` |
| `pages` | `PagesDomain`, `PagesProject` |
| `pipelines` | `PipelinesPipeline`, `PipelinesSink`, `PipelinesStream` |
| `queues` | `Queue`, `QueueConsumer`, `QueuesEventSubscription`, `QueueTags` |
| `r2` | `R2Bucket`, `R2LifecycleRule`, `R2CorsPolicy`, `R2BucketLockConfiguration`, `R2LocalUploads`, `R2BucketTags`, `R2EventNotification`, `R2Catalog`, `R2PublicAccess`, `R2CustomDomain` |
| `realtime` | `RealtimeSfuApp` |
| `secondaryDns` | `SecondaryDnsAcl`, `SecondaryDnsTsig` |
| `secretsStore` | `SecretsStore`, `SecretsStoreSecret` |
| `smartShield` | `SmartShieldSchedule` |
| `ssl` | `SSLAccountCustomCsr`, `SSLCertificatePack`, `SSLClientCertificate`, `SSLHostnameOriginPullCertificate`, `SSLKeylessCertificate`, `SSLOriginCaCertificate`, `SSLOriginPullCertificate`, `SSLOriginTrustStoreCertificate`, `SSLZoneCustomCsr` |
| `stream` | `StreamLiveInput`, `StreamWatermark` |
| `tokens` | `AccountToken` |
| `tunnels` | `Tunnel`, `TunnelVirtualNetwork`, `TunnelRoute`, `TunnelHostnameRoute`, `TunnelWarpConnector`, `TunnelWarpConnectorHostname` |
| `turnstile` | `TurnstileWidget` |
| `vectorize` | `VectorizeIndex`, `VectorizeMetadataIndex` |
| `vulnerabilityScanner` | `VulnerabilityScannerCredential`, `VulnerabilityScannerCredentialSet`, `VulnerabilityScannerTargetEnvironment` |
| `wafDetections` | `LeakedCredentialDetection` |
| `waitingRooms` | `WaitingRoom`, `WaitingRoomEvent` |
| `web3` | `Web3ContentListEntry` |
| `webAnalytics` | `WebAnalyticsSite` |
| `workers` | `WorkerScript`, `WorkerSubdomain` |
| `workersForPlatforms` | `DispatchNamespace` |
| `workersRouting` | `WorkersCustomDomain`, `WorkersRoute` |
| `workflows` | `Workflow`, `WorkflowsScriptTriggers` |

### Physical naming

Cloudflare services enforce different character sets, separators, and length limits across resources (see [Physical Names](../../core/physical-names.md)):

- **Generated names (`<app>--<stage>--<base>-<instance>`, create-first replacement)** – Workers (`$worker`, `worker()`, `WorkerScript`) accept an `id` of 1–63 characters (`[a-z0-9-]`, no leading or trailing hyphen) with `ScriptName` capped at 54 characters; `AccountToken` `Name` is capped at 120 characters; `SecretsStoreSecret` `Name` is capped at 255 characters.
- **Validated identifiers** – `$durableObject`, `$workflow` and `kvJson()` accept an `id` of 1–64 characters (`[A-Za-z0-9_-]`); `ContainerApplication` names use single hyphens (`<app>-<stage>-<id>-<hash>`, max 253 bytes, no leading digit or hyphen, no trailing hyphen, no `--`); default `ContainerImage` repositories use `<app>--<stage>--<id>`; `FlagshipFlag` requires an immutable `Key`, unique in its app (1–64 characters, `[A-Za-z0-9_-]`).
- **Explicit names (delete-first replacement guarded by loss protection)** – `R2Bucket` requires an immutable `BucketName` (3–63 characters, `[a-z0-9-]`, no leading or trailing hyphen); `VectorizeIndex` requires an immutable `IndexName` (2–64 characters, `[a-z0-9_-]`, starting with a letter, no trailing hyphen or underscore); `ArtifactsNamespace` requires an immutable `Namespace` (2–63 characters, `[A-Za-z0-9._-]`, starting with a letter or digit, no trailing hyphen, no `..`); `ArtifactsRepository` requires an immutable `RepositoryName` (1–256 characters, `[A-Za-z0-9._-]`, starting with a letter or digit, no `..`); `Workflow` requires an immutable `WorkflowName` (1–64 characters, `[A-Za-z0-9_-]`, no leading hyphen); `KVNamespace` requires a unique `Title` (1–512 characters, updatable in place); `D1Database` requires a unique, immutable `DatabaseName` (1–255 characters, `[A-Za-z0-9_-]`, starting with a letter or digit); `Queue` requires a unique `QueueName` (1–63 characters, `[a-z0-9-]`, no leading or trailing hyphen, updatable in place); `FlagshipApp` requires an `AppName`, which doesn't have to be unique (1–64 characters, `[A-Za-z0-9_-]`, updatable in place); `PipelinesStream` requires a unique, immutable `StreamName` (1–128 characters, `[A-Za-z0-9_]`, unique ignoring case); `TurnstileWidget` requires a `WidgetName`, which doesn't have to be unique (1–254 characters, updatable in place); `Tunnel` requires a unique `TunnelName` and `TunnelVirtualNetwork` a unique `VirtualNetworkName` (1–256 characters), both updatable in place; `RulesList` requires a unique, immutable `ListName` (1–50 characters, `[a-z0-9_]`); `AiGateway` requires a unique, immutable `GatewayId` (1–64 characters, `[a-z0-9_-]`, no leading, trailing or double hyphens).
