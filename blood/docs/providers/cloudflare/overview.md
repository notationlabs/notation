# Cloudflare Overview

The namespace `notation.cloudflare` deploys Cloudflare Workers, Durable Objects, Containers, Workflows, Queues, KV, D1, R2 and the other resources listed below with Notation Deploy. Blood runtime handlers compile to WebAssembly while infrastructure declarations wire bindings, permissions, and outputs automatically.

## Before you start

The quickstart below deploys a Worker, a KV namespace, and an R2 bucket from a new project directory.

| Prerequisite | Requirement |
| :--- | :--- |
| Blood | Version 0.0.23 with a C compiler on your `PATH` |
| WebAssembly linker | Install LLVM's `wasm-ld` and put it on your `PATH` |
| curl | Version 8.3 or newer for live calls |
| Git | Used during state setup to confirm `.env` is ignored |
| Subdomain | A `workers.dev` subdomain under **Workers & Pages** in the Cloudflare dashboard |
| R2 subscription | Enabled under **Storage & databases > R2 > Overview** when deploying R2 buckets |
| API token | Configured with the permissions in [Credentials](#credentials) |

Deploy does not create your account's `workers.dev` subdomain. Complete that setup in the Cloudflare dashboard before deploying a Worker with a public URL or a managed state store.

## Credentials

Every live Cloudflare `plan`, `deploy`, and `destroy` command reads `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. [Create an API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) for your account with only the permissions your resources require:

| Permission | Needed for |
| :--- | :--- |
| Workers Scripts: Edit | Managed state store, Workers, Durable Objects, Workflows, and `workers.dev` URLs |
| Workers KV Storage: Edit | KV namespaces and values |
| Workers R2 Storage: Edit | R2 buckets |
| D1: Edit | D1 databases |
| Tag: Write | D1 database, queue and R2 bucket tags |
| Workers R2 Data Catalog: Write | Basin Catalog |
| Queues: Edit | Queues and consumers |
| Workers Routes: Edit | Worker routes on a zone |
| Access Policies: Write | Access policies |
| DNS: Edit | DNS records on a zone |
| Cloudflare Tunnel: Write | [Tunnels](./tunnels.md), virtual networks and their routes |
| Cloudflare One Connectors: Write | [Mesh nodes](./tunnels.md#mesh-node) and their hostnames |
| DNS View: Write | [Internal DNS views](./dns.md#internal-view) |
| Magic Transit: Write | [BGP filter profiles](./magic-transit.md#bgp-filter-profile) |
| DDoS Protection: Write | [Protected prefixes](./magic-transit.md#protected-prefix) |
| Account Settings: Write | [Secondary DNS](./secondary-dns.md) |
| IP Prefixes: Write | [Service bindings](./addressing.md) |
| Account Filter Lists: Edit | [Lists](./lists.md) |
| SSL and Certificates: Write | [Certificates](./ssl.md) on a zone |
| Cloud Email Security: Write | [Email Security](./email-security.md) policies |
| Cloudflare One Networks: Write | The subnets of [Devices](./devices.md) |
| Zero Trust: Write | [Data Loss Prevention](./dlp.md), [Devices](./devices.md) and [Gateway](./gateway.md) |
| Pipelines: Write and Workers R2 Storage: Write | [Pipelines](./pipelines.md) |
| AI Gateway: Write | [AI Gateway](./ai-gateway.md) policies and datasets |
| AI Search: Write | [AI Search](./ai-search.md) tokens |
| Realtime | [Realtime](./realtime.md) SFU apps |
| MoQ: Write | [Media over QUIC](./moq.md) relays |
| Stream: Write | [Stream](./stream.md) watermarks |
| Containers: Edit | Container images, applications, and registries |
| Cloudflare DEX: Write | [Digital Experience Monitoring](./digital-experience.md) |
| DLS: Write and IP Prefixes: Write | [Data Localization](./data-localization.md) |
| Account Firewall Access Rules: Write, Firewall Services: Write, Page Shield, Zone WAF: Write | The rules on the page [Firewall](./firewall.md) |
| Load Balancing: Monitors and Pools: Write | [Load balancer monitors](./load-balancers.md) |
| Page Rules: Write | [Page Rules](./page-rules.md) |

The quickstart needs Workers Scripts, Workers KV Storage, and Workers R2 Storage edit permissions. Worker routes and DNS records require zone-scoped permissions on the target zone.

Export both credentials in your shell before running CLI commands:

```sh [Terminal]
export CLOUDFLARE_ACCOUNT_ID="your-cloudflare-account-id"
export CLOUDFLARE_API_TOKEN="your-cloudflare-api-token"
```

### Account binding

Account resources record `AccountId` in deployment state and reuse that account for updates and deletes. Zone resources such as `WorkersRoute` and `DNSRecord` record `ZoneId`. Changing `CLOUDFLARE_ACCOUNT_ID` cannot move an existing account resource to another account; destroy the original stage first or target a new stage instead.

## Quickstart

[Install the CLI](../../cli/overview.md#install) and create an app:

```sh [Terminal]
notation new orders
cd orders
```

The new folder contains an AWS example. In this fresh project, remove its four example files. Leaving `infra/api.blood` in place defines `orders.infra` twice.

```sh [Terminal]
rm infra/api.blood runtime/todos.blood shared/todos.blood todos_tests.blood
```

Keep the package and workspace files. Replace `main.blood` and add the other three files below.

::code-group

```blood [shared/orders.blood]
namespace orders

@derive(std.Json)
pub struct Limits {
    pub max_items: u64
}

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct OrderStatus {
    pub order_id: str
    pub cached: Option<str>
    pub has_receipt: bool
    pub max_items: u64
}
```

```blood [runtime/orders.blood]
namespace orders.runtime

@derive(notation.cloudflare.Worker)
pub fn status(id: str) -> orders.OrderStatus
    needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding } {
    let cached = notation.cloudflare.kv_get("CACHE", id)?
    let receipt = notation.cloudflare.r2_get("RECEIPTS", "$id.json")?
    let limits = notation.cloudflare.json<orders.Limits>("CONFIG")?
    orders.OrderStatus {
        order_id: id.clone(),
        cached,
        has_receipt: receipt.is_some(),
        max_items: limits.max_items,
    }
}
```

```blood [infra/orders.blood]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let cache = notation.cloudflare.kv_namespace(
        id: "orders-cache",
        title: "$prefix--orders-cache",
    )
    let receipts = notation.cloudflare.r2_bucket(
        id: "orders-receipts",
        name: "$prefix--orders-receipts",
    )
    let _ = runtime.status.worker(
        id: .Some("status"),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [
            ("CACHE", .Kv(cache)),
            ("RECEIPTS", .R2(receipts)),
            ("CONFIG", .Json(notation.value(Limits { max_items: 50 }))),
        ],
    )
}
```

```blood [main.blood]
namespace orders

pub fn main() needs { std.sys.Env, std.sys.Stdio } fails { notation.cloudflare.NoAccount } {
    let app = notation.App {
        name: "orders",
        default_stage: "dev",
    }
    provide { notation.cloudflare.Provider.Program, notation.Infra.Program(app) } {
        infra()
    }
}
```

::

Include `notation.Infra.app()` and `notation.Infra.stage()` in explicit KV titles and R2 bucket names so multiple stages can share a Cloudflare account without colliding.

### Preview and deploy

Preview the five resources locally with `notation plan`. The [simulator](../../cli/sim.md#simulator-boundaries) cannot run this handler's R2 read.

Choose [shared state](../../core/state.md) **before the first live deploy** if a colleague will deploy this stage. Otherwise keep the local database in `.notation/workflows.db`. Changing the store later does not transfer the records.

Build the Worker, check the live plan and deploy the `dev` stage. The live commands also build the Worker, so you can skip the separate compile once you have checked your toolchain.

```sh [Terminal]
notation compile
notation plan --live
notation deploy --live --pretty
```

### Call the Worker

Copy the URL of the `status` Worker from the end of `notation deploy --live`. Append `/?id=1042` to that URL. For example,

```sh [Terminal]
curl "https://<script-name>.<your-subdomain>.workers.dev/?id=1042"
```

Because both stores start empty, the Worker responds with `{"orderId":"1042","cached":null,"hasReceipt":false,"maxItems":50}`.

### Local previews without live calls

Run `plan` without `--live` to inspect declarations without contacting Cloudflare:

```sh [Terminal]
notation plan
```

`notation.cloudflare.Provider.Program` still requires `CLOUDFLARE_ACCOUNT_ID` to be set in your shell for local plans, even though no API call leaves your machine.

### Delete the stage

The deployed Worker has a public URL until you remove the stage:

```sh [Terminal]
notation destroy --live --stage dev
```

`destroy` deletes the Worker, the KV namespace, and the R2 bucket. It leaves the shared `orders-state` Worker running because other stages can use it; delete that Worker in Cloudflare once no stage needs its data.

## Reference

### Provider layer and bundle

`notation.cloudflare` exposes one provider layer and one combined effect bundle for infrastructure functions:

| Symbol | Description |
| :--- | :--- |
| `notation.cloudflare.Provider` | Service returning the active account ID from `account_id()` |
| `notation.cloudflare.Provider.Program` | Layer reading `CLOUDFLARE_ACCOUNT_ID` from `std.sys.Env` |
| `notation.cloudflare.Infra` | Effect bundle combining `notation.Infra` and `notation.cloudflare.Provider` |
| `notation.cloudflare.NoAccount` | Error returned when `CLOUDFLARE_ACCOUNT_ID` is unset |

Provide both `notation.cloudflare.Provider.Program` and `notation.Infra.Program(app)` inside `main()`. Infrastructure functions that declare Cloudflare resources write `needs { notation.cloudflare.Infra }`.

### Managed state and stateless deployments

Set `state: .Some(store)` on `notation.App` to store deployment state in a managed Cloudflare Worker, or leave `state: .None` for local SQLite at `.notation/workflows.db` (see [State](../../core/state.md)).

For a bootstrap project, set `stateless: true` on `notation.App`. [Workers](./workers.md#stateless-workers) require an explicit `identity`. [KV](./kv.md#stateless-kv) uses the namespace title and can overwrite existing keys. Run one writer at a time and delete retired resources in Cloudflare.

### Supported resource types

High-level declarations in `notation.cloudflare` emit these resource types:

| Service | Resource types |
| :--- | :--- |
| [Access](./access.md) | `AccessPolicy`, `AccessCertificate`, `AccessIdpFederationGrant`, `AccessUserPopulation` |
| [Accounts](./accounts.md) | `AccountOauthClient`, `AccountResourceGroup` |
| [Addressing](./addressing.md) | `AddressingServiceBinding` |
| [AI Gateway](./ai-gateway.md) | `AiGatewayPolicy`, `AiGatewayDataset` |
| [AI Search](./ai-search.md) | `AiSearchToken` |
| [API Shield](./api-shield.md) | `ApiShieldTokenRule` |
| Artifacts | `ArtifactsNamespace`, `ArtifactsRepository` |
| [Cloudforce One](./cloudforce-one.md) | `CloudforceOneSkill` |
| Containers | `ContainerApplication`, `ContainerImage`, `ContainerRegistry` |
| [D1](./d1.md) | `D1Database`, `D1DatabaseTags` |
| [Data Localization](./data-localization.md) | `DataLocalizationPrefixBinding` |
| [Data Loss Prevention](./dlp.md) | `DLPCustomPromptTopic`, `DLPDataClass`, `DLPDataTag`, `DLPEmailRule`, `DLPProximityWordValidator`, `DLPSensitivityLevel` |
| [Devices](./devices.md) | `DevicesDeploymentGroup`, `DevicesIpProfile`, `DevicesManagedNetwork`, `DevicesTunnelHostname`, `DevicesWarpSubnet` |
| [Digital Experience Monitoring](./digital-experience.md) | `DigitalExperienceRule`, `DigitalExperienceTest` |
| [DNS](./dns.md) | `DNSInternalView`, `DNSRecord` |
| [Email Security](./email-security.md) | `EmailSecurityAllowPolicy`, `EmailSecurityBlockedSender`, `EmailSecuritySendingDomainRestriction`, `EmailSecurityTrustedDomain`, `EmailSecurityUrlIgnorePattern` |
| [Firewall](./firewall.md) | `FirewallAccountAccessRule`, `FirewallUserAccessRule`, `FirewallUserAgentRule`, `FirewallZoneLockdown` |
| [Gateway](./gateway.md) | `GatewayPacFile`, `GatewayProxyEndpoint`, `GatewayTrafficProfile` |
| KV | `KVNamespace`, `KVValue`, `KVJsonValue` |
| [Lists](./lists.md) | `RulesList` |
| [Load Balancers](./load-balancers.md) | `LoadBalancerMonitor`, `UserLoadBalancerMonitor` |
| [Magic Transit](./magic-transit.md) | `MagicTransitBgpFilterProfile`, `MagicTransitTcpProtectionPrefix` |
| [Media over QUIC](./moq.md) | `MoqRelay` |
| [Page Rules](./page-rules.md) | `PageRule` |
| [Page Shield](./firewall.md#page-shield-policy) | `PageShieldPolicy` |
| [Pipelines](./pipelines.md) | `PipelinesPipeline` |
| [Queues](./queues.md) | `Queue`, `QueueConsumer`, `QueueTags` |
| R2 | `R2Bucket`, `R2PublicAccess`, `R2LifecycleRule`, `R2CorsPolicy`, `R2BucketLockConfiguration`, `R2LocalUploads`, `R2BucketTags`, `R2EventNotification`, `R2Catalog`, `R2CustomDomain` |
| [Realtime](./realtime.md) | `RealtimeSfuApp` |
| [Secondary DNS](./secondary-dns.md) | `SecondaryDnsAcl`, `SecondaryDnsTsig` |
| Secrets Store | `SecretsStore`, `SecretsStoreSecret` |
| [SSL](./ssl.md) | `SSLCertificatePack`, `SSLHostnameOriginPullCertificate`, `SSLKeylessCertificate`, `SSLOriginPullCertificate`, `SSLOriginTrustStoreCertificate` |
| [Stream](./stream.md) | `StreamWatermark` |
| [Threat Intelligence](./intel.md) | `IntelSinkholeIngress` |
| Tokens | `AccountToken` |
| [Tunnels](./tunnels.md) | `Tunnel`, `TunnelVirtualNetwork`, `TunnelRoute`, `TunnelHostnameRoute`, `TunnelWarpConnector`, `TunnelWarpConnectorHostname` |
| Vectorize | `VectorizeIndex`, `VectorizeMetadataIndex` |
| [Vulnerability Scanner](./vulnerability-scanner.md) | `VulnerabilityScannerCredential`, `VulnerabilityScannerCredentialSet`, `VulnerabilityScannerTargetEnvironment` |
| [WAF detections](./firewall.md#leaked-credentials) | `LeakedCredentialDetection` |
| [Web3](./web3.md) | `Web3ContentListEntry` |
| Workers | `WorkerScript`, `WorkerSubdomain` |
| Workers routing | `WorkersRoute` |
| Workflows | `Workflow`, `WorkflowsScriptTriggers` |

### Physical naming

Cloudflare services enforce different character sets, separators, and length limits (see [Physical Names](../../core/physical-names.md)):

- **Generated names** – Workers accept an ID of 1 to 63 lowercase letters, digits, or internal hyphens, with physical `ScriptName` capped at 54 characters; replacements create the new Worker before deleting the old one.
- **Validated identifiers** – Durable Object namespaces use stable IDs that preserve stored state across class renames and host transfers; container image repositories use up to 255 lowercase `[a-z0-9]` characters separated by `.`, `_`, `__`, `-`, or `/`.
- **Explicit names** – `R2Bucket` requires 3 to 63 lowercase letters, digits, or internal hyphens; `KVNamespace` titles accept 1 to 512 characters and update in place; `Workflow` names accept 1 to 64 letters, digits, underscores, or hyphens with no leading hyphen and trigger replacement when changed.
