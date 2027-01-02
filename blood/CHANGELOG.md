# Blood release notes

## Unreleased

Deploy now keeps the secrets of a Worker that were never in your code, such as those that you added in the Cloudflare dashboard or with `wrangler secret put`.

**Before, each deploy that updated the Worker deleted these secrets, and the plan didn't show it.** If you add secrets this way, check that each Worker still has them. Cloudflare can't give back the value of a deleted secret, so set each missing one again after you upgrade. Deploy still deletes a secret that you remove from your code. See [Workers](docs/providers/cloudflare/workers.md).

## v0.46.0

State, plans, events and errors now have a salted hash in place of most sensitive values, such as an environment variable of a Lambda function. The first deploy replaces these values where the state already has them, without changing a cloud resource. Everyone who deploys an app has to upgrade together, CI included. See [State](docs/core/state.md#secret-values).

**You can't go back to an older version after that deploy.** An older CLI would update or replace resources, and write the secret values into the state again.

If you passed a secret as a plain value, change that secret after the upgrade. Older workflow logs and copies of the state can still have it.

If a deploy fails while it replaces a credential, such as a Cloudflare API token, fix the error and run `notation deploy` again until it succeeds. Until then, a resource can still have the old credential, which no longer works.

**Some sensitive values can still be stored as plain text.** This can happen when a secret of one resource is used inside a larger setting of another. Keep protecting your state, plans and logs as you would protect a secret, and pass passwords and tokens as credentials.

Declare an AI Gateway's dynamic routes with `ai_gateway_dynamic_route`, and its provider keys with `ai_gateway_provider_key`, of `notation.cloudflare`. `ai_gateway_provider_key` is **Untested**, so deploy refuses to replace it. See [AI Gateway](docs/providers/cloudflare/ai-gateway.md).

Declare a page that Cloudflare Access shows with `access_custom_page`. See [Access](docs/providers/cloudflare/access.md). Declare a group of account members with `account_user_group`. See [Accounts](docs/providers/cloudflare/accounts.md). These resources are **Untested**, so deploy refuses to replace them.

Declare more Cloudflare resources with functions of `notation.cloudflare`. They are **Untested**, so deploy refuses to replace them.

- `api_shield_schema` uploads an OpenAPI document that Cloudflare compares requests with. See [API Shield](docs/providers/cloudflare/api-shield.md#schema).
- `dns_nameserver_set` gives the domains of an account name servers with names of your own. See [DNS](docs/providers/cloudflare/dns.md#nameserver-set).
- `load_balancer_monitor_group` lets several monitors decide whether a server is down. See [Load Balancers](docs/providers/cloudflare/load-balancers.md#monitor-group).

`firewall_user_agent_rule` is no longer Untested. Deploy refuses to move a rule to another zone, and no longer changes a rule again on each deploy if its description has a quote or an `&`. The same fix applies to the notes of `firewall_account_access_rule` and `firewall_user_access_rule`. See [Firewall](docs/providers/cloudflare/firewall.md).

Deploy now refuses to change a `firewall_zone_lockdown` that is paused or has a `priority`. Before, Cloudflare's update turned a paused rule on, which blocks visitors, and removed the priority. Declare a second rule with the new values instead.

## v0.45.0

Declare resources for these Cloudflare services with functions of `notation.cloudflare`. They are **Untested**, so deploy refuses to replace them.

- `api_shield_token_rule` checks the tokens of API requests. See [API Shield](docs/providers/cloudflare/api-shield.md).
- `cloudforce_one_skill` runs a prompt on threat articles. See [Cloudforce One](docs/providers/cloudflare/cloudforce-one.md).
- `intel_sinkhole_ingress` sends traffic to a sinkhole. See [Threat Intelligence](docs/providers/cloudflare/intel.md).
- `vulnerability_scanner_target_environment`, `vulnerability_scanner_credential_set` and `vulnerability_scanner_credential` tell a scan which zone to check and how to sign in. See [Vulnerability Scanner](docs/providers/cloudflare/vulnerability-scanner.md).
- `web3_content_list_entry` blocks IPFS content. See [Web3](docs/providers/cloudflare/web3.md).

Declare Cloudflare's firewall rules with `firewall_account_access_rule`, `firewall_user_access_rule`, `firewall_user_agent_rule` and `firewall_zone_lockdown`, and its detections with `page_shield_policy` and `leaked_credential_detection`. See [Firewall](docs/providers/cloudflare/firewall.md). Declare a Page Rule with `page_rule`. See [Page Rules](docs/providers/cloudflare/page-rules.md). Declare the health checks of load balancers with `load_balancer_monitor` and `user_load_balancer_monitor`. See [Load Balancers](docs/providers/cloudflare/load-balancers.md). These resources are **Untested**, and deploy refuses to replace them.

Declare more Cloudflare network resources with `notation.cloudflare`. All of them are **Untested**, so deploy refuses to replace them:

- `addressing_service_binding`. See [Addressing](docs/providers/cloudflare/addressing.md).
- `dns_internal_view`. See [DNS](docs/providers/cloudflare/dns.md#internal-view).
- `magic_transit_bgp_filter_profile` and `magic_transit_tcp_protection_prefix`. See [Magic Transit](docs/providers/cloudflare/magic-transit.md).
- `secondary_dns_acl` and `secondary_dns_tsig`. See [Secondary DNS](docs/providers/cloudflare/secondary-dns.md).
- `tunnel_warp_connector` and `tunnel_warp_connector_hostname`. See [Tunnels](docs/providers/cloudflare/tunnels.md#mesh-node).

Declare the allow policies, blocked senders, trusted domains, TLS restrictions and URL ignore patterns of Cloudflare Email Security with `email_security_allow_policy`, `email_security_blocked_sender`, `email_security_trusted_domain`, `email_security_sending_domain_restriction` and `email_security_url_ignore_pattern` of `notation.cloudflare`. They are untested, so deploy refuses to replace them. See [Email Security](docs/providers/cloudflare/email-security.md).

Declare the settings of devices that run the Cloudflare One Client with `devices_deployment_group`, `devices_ip_profile`, `devices_managed_network`, `devices_tunnel_hostname` and `devices_warp_subnet` of `notation.cloudflare`. These resources are untested. See [Devices](docs/providers/cloudflare/devices.md).

Declare the traffic profiles, proxy endpoints and PAC files of Cloudflare Gateway with `gateway_traffic_profile`, `gateway_proxy_endpoint` and `gateway_pac_file` of `notation.cloudflare`. These resources are untested. See [Gateway](docs/providers/cloudflare/gateway.md).

Declare Cloudflare Data Loss Prevention resources with `dlp_custom_prompt_topic`, `dlp_data_class`, `dlp_data_tag`, `dlp_email_rule`, `dlp_proximity_word_validator` and `dlp_sensitivity_level` of `notation.cloudflare`. They are untested, so deploy refuses to replace them. See [Data Loss Prevention](docs/providers/cloudflare/dlp.md).

Declare the tests and rules of Cloudflare's Digital Experience Monitoring with `digital_experience_test` and `digital_experience_rule` of `notation.cloudflare`. They are untested, so deploy refuses to replace them. See [Digital Experience Monitoring](docs/providers/cloudflare/digital-experience.md).

Keep the traffic of your own IP addresses in a region with `data_localization_prefix_binding` of `notation.cloudflare`. It is untested, so deploy refuses to replace it. See [Data Localization](docs/providers/cloudflare/data-localization.md).

Declare SSL certificates of a Cloudflare zone with `ssl_certificate_pack`, `ssl_keyless_certificate`, `ssl_origin_pull_certificate`, `ssl_hostname_origin_pull_certificate` and `ssl_origin_trust_store_certificate` of `notation.cloudflare`. They are untested, so deploy refuses to replace them. See [SSL](docs/providers/cloudflare/ssl.md).

Declare a Cloudflare Realtime SFU app with `realtime_sfu_app` of `notation.cloudflare`. See [Realtime](docs/providers/cloudflare/realtime.md).

Declare an AI Search token, a Stream watermark and a Media over QUIC relay with `ai_search_token`, `stream_watermark` and `moq_relay` of `notation.cloudflare`. These three are **Untested**. See [AI Search](docs/providers/cloudflare/ai-search.md), [Stream](docs/providers/cloudflare/stream.md) and [Media over QUIC](docs/providers/cloudflare/moq.md).

## v0.44.0

Declare Cloudflare tunnels, and the private addresses and hostnames that they serve, with `tunnel`, `tunnel_virtual_network`, `tunnel_route` and `tunnel_hostname_route` of `notation.cloudflare`. See [Tunnels](docs/providers/cloudflare/tunnels.md).

Declare the policies and datasets of a Cloudflare AI Gateway with `ai_gateway_policy` and `ai_gateway_dataset` of `notation.cloudflare`. See [AI Gateway](docs/providers/cloudflare/ai-gateway.md).

Declare a Cloudflare list of IP addresses, redirects, hostnames or ASNs with `rules_list` of `notation.cloudflare`. See [Lists](docs/providers/cloudflare/lists.md).

Declare Access certificates, identity provider grants and user populations with `access_certificate`, `access_idp_federation_grant` and `access_user_population` of `notation.cloudflare`. See [Access](docs/providers/cloudflare/access.md#other-access-resources). Declare OAuth clients and resource groups of an account with `account_oauth_client` and `account_resource_group`. See [Accounts](docs/providers/cloudflare/accounts.md). These resources are Untested.

`notation` now depends on `regex` and `blueprints`. Run `blood pkg lock` after you upgrade, and commit `package.lock`.

## v0.42.0

**If you use a Cloudflare state store and come from v0.40.0 or earlier, upgrade to v0.41.0 first**, with the steps [below](#upgrading-from-v0400). Run `notation plan --live` for every stage that shares the store, then upgrade to this version. This version can't open a store that v0.40.0 or earlier used last. The store then stops with an error and its data stays as it was. To go on, deploy the store with v0.41.0.

From v0.41.0, upgrade the CLI on every machine, then deploy the state store. State in a local file isn't affected.

## v0.41.0

### Upgrading from v0.40.0

This release renames the resource IDs in the state. The first deploy or destroy of a stage does the rename, without changing or replacing a cloud resource. `plan` and `status` leave the state as it is. After the rename, v0.40.0 refuses to work with that stage, and you can't go back.

The v0.40.0 error names a record called `Notation state v2 (upgrade the CLI)`. The TypeScript CLI also tells you to destroy the stack. **Don't destroy it.** Upgrade the CLI on that machine.

**If you share state, upgrade every machine and CI job together.**

1. Pause CI and stop watchers. Let deploys and destroys finish in every stage that shares the store.
2. [Update the commands and the project](docs/cli/overview.md#install) on every machine. Run the installer for the new Git tag. Set the same tag for `notation` in `package.blood`, run `blood pkg lock` and commit `package.blood` and `package.lock`. If you use the TypeScript CLI, update it and the framework packages to match. If you copy the binary, keep its matching `notation-coordinator.mjs` beside it.
3. Keep the app name, stage, secret destinations, `NOTATION_TRACK_KEY` and the IDs in your code unchanged. Apply the [queue migration](#cloudflare-queues) below if it applies to you. If you have your own TypeScript resource classes, set [`deletes`](#deletes-need-approval) on each of them.
4. Follow the instructions for your store.
5. Run `notation plan --live` for each stage. If it asks for `--confirm-target`, see [AWS account and region](#aws-account-and-region).
6. Deploy each stage.
7. [Update your scripts and CI jobs](#commands-scripts-and-ci), then start them again.

| Store        | What to do                                                                                                                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shared       | Keep the Worker, namespace, URL and original token. The token must be a single line. Run [`notation state deploy --live`](docs/cli/state-deploy.md#upgrade-the-runtime) once for a managed store. For an external store, ask its operator to update the coordinator in place. Do this before the first plan. |
| Local SQLite | Keep `.notation/workflows.db` or your existing `NOTATION_DATABASE_PATH`. No store upgrade is needed.                                                                                                                                                                                                         |
| Stateless    | Keep the same Worker identity and generated credentials. Check the serving version and bindings, then run `notation deploy --live` with one writer. There is no plan or destroy.                                                                                                                             |

A new CLI refuses the v0.40.0 coordinator. Until a stage has had its first deploy with this release, a v0.40.0 TypeScript CLI can still change it, without the new checks. The v0.40.0 Blood engine can only plan such a stage. Running `state deploy` from a v0.40.0 checkout puts the old coordinator back for every stage.

Changing stores does not move records. If you select shared state and only your local database has records for the stage, the CLI stops. [Keep using that database](docs/core/state.md#before-sharing-a-stage) to keep the resources. If both stores have records, the CLI warns and uses the shared store.

### Resource IDs

Every resource ID now starts with its provider and product. `sqs-queue:orders` is now `aws:sqs-queue:orders`, and a KV namespace that you declare with the ID `orders` is `cloudflare:kv-namespace:orders`. Use the full IDs with `--replace`, `--credential` and `--override-loss-protection`, and in scripts that read JSON output.

### Deletes need approval

`deploy` lists the data that it would delete, such as the messages in a queue, and asks before it goes on. `destroy` asks before it deletes anything. If Notation can't ask, such as in CI or when a coding agent runs it, it changes nothing, exits with code 3 and prints the command that approves the list. `watch` never deletes data.

Each TypeScript resource class of your own has to set `deletes`, to the name of the data that a delete loses or to `false`.

### AWS account and region

Notation now saves the AWS account and region of a stage. `plan`, `deploy` and `destroy` stop before they read or change a resource if `AWS_REGION` or your credentials point to another place.

A stage from v0.40.0 gets its account and region from the ARNs in its state. If that is not enough, check where the resource is and pass `--confirm-target <account>/<region>`. If v0.40.0 deployed a stage in several regions, run `destroy` in each account and region that the CLI lists.

### Commands, scripts and CI

- Output is text unless you pass `--json`, also through a pipe. `plan --json` prints one event on each line.
- The exit code is 0 if the command worked, 1 if it failed and may have changed something, 2 if it stopped before it changed anything and 3 if it needs approval.
- A job that runs `destroy`, or a deploy that deletes data, needs `--yes`, or `--approve <code>` for one particular list.
- `plan`, `deploy` and `destroy` check the login of each provider before they make a change.
- [`notation status`](docs/cli/status.md) lists what is deployed.

### Cloudflare queues

`notation.cloudflare.queue()` now returns a `Queue` handle. Keep the same ID and name. The ID must fit in 1 to 64 bytes. If you previously stored the result as a `notation.Output`, call `queue_id()` on the handle.

```blood
let jobs = notation.cloudflare.queue(id: "queue:jobs", name: "orders--dev--jobs")
let queue_id: notation.Output = jobs.queue_id()
```

Use `jobs.name()` for the queue name output. Pass `.Queue(jobs)` directly to a Worker binding or R2 notification. You can now [declare consumers and tags, send messages and handle batches](docs/providers/cloudflare/queues.md). [`sim`](docs/cli/sim.md#cloudflare-queues) delivers messages to local consumers.

### Replacements and credentials

- Give the machines that plan and deploy access to the credential **values** for a replacement and any dependents that must be recreated. An unchanged revision is insufficient. For known replacements, both engines check available sources before making cloud changes. If a check fails, restore access to the named source and retry. A source that depends on a new or replaced resource must wait for its inputs.
- For a KV value at the same key, `--replace` deletes the old value before creating the new one, even if you also edit the value. Changing the key creates the new value first. Resources with generated physical names also replace create-first. Review [replacement order](docs/cli/deploy.md#replacement-order) for downtime and data loss.
- If a late token rotation changes a binding already deployed, Blood refreshes the consumer and its readers. If a refresh fails, fix the error and deploy again promptly. Some consumers may still use the revoked token.

### Interrupted deployments

- Press Ctrl-C once and let Blood record the results of calls in progress. After a crash, [check unfinished creates](docs/core/recovery.md#unfinished-creates) and retry against the same store. Both engines check lock ownership before provider changes. The coordinator rejects late writes after another run takes the lock. A request already sent can still succeed.
- If a replacement loses its reply and lookup finds the old key, both engines keep the old and new dependencies so destroy can still remove resources in order.
- After an interrupted delete, plan treats provider IDs and computed outputs as uncertain. If you still declare the resource, deploy checks whether it exists before reusing its outputs, even with drift detection off. This requires a provider read operation.
- Either engine can continue from the other's records. Provider fields, tagged values and credential revisions survive the switch. If a provider is unavailable during cleanup, Blood keeps the affected records and their dependencies, including dependencies of retired instances.

### Running Blood apps

- The Blood engine can create, upgrade and use shared state, read and write built-in credentials and deploy [stateless Workers](docs/providers/cloudflare/workers.md#stateless-workers) and [KV](docs/providers/cloudflare/kv.md#stateless-kv) without Node.js. Install curl 8.3 or newer for HTTPS and `op` for 1Password. See [when you need Node.js](docs/cli/overview.md#nodejs-companion-features).
- Both engines package single files and Lambda executables without a system `zip` command. Keep matching archives. Rebuilding a missing ZIP can change its hash and trigger a Lambda upload. Keep the executable under 250 MiB and the direct upload at or below 50 MiB.
- Workers can bind [D1](docs/providers/cloudflare/d1.md), [Workflows](docs/providers/cloudflare/workflows.md), Vectorize and Artifacts. You can manage D1 database tags and host a workflow on one Worker while calling it from another. Stateless Workers can inherit unchanged secrets when publishing new code.
- If the project has both configuration files, `--config ./package.blood` selects the Blood app.
- [Watch](docs/cli/watch.md) batches Blood edits for 50 ms. After a failed deploy, fix the error and save again. The CLI reports build progress, redacts known credentials from diagnostics and prints public Worker URLs after a successful stateful live deploy in pretty mode.

### TypeScript apps on the Blood engine

- Keep Node.js and a matching `@notation/cli` in the app or a parent workspace. Blood can use the app's AWS SDK credentials, including container roles, without the AWS CLI.
- If your class changes a built-in operation or rule, such as `rejectChange`, use `--engine typescript` or [remove the override](docs/core/moving-from-typescript.md#classes-that-change-a-built-in-type). Blood stops before applying changes it cannot honour.
- The Blood engine reads independent resources concurrently during live plans for both languages. Operations on your TypeScript classes can also overlap. Keep request-specific values out of shared variables.
- TypeScript providers retain explicit `undefined` properties across calls. An omitted optional setting no longer causes an update just because TypeScript recorded it as `undefined`. In JSON plans, undefined array entries appear as `null` and literal objects keep their `$type` fields.
- On Linux, watch picks up new files matching `files.runtime` even when you create the directory and files together.

### Provider errors

- If SQS cannot confirm a queue, check its name, AWS region and `sqs:GetQueueUrl` permission. An otherwise successful lookup without a queue URL stops the operation.
- Notation retries API Gateway conflicts caused by concurrent edits. A missing continuation page during a [route or authorizer lookup](docs/providers/aws/api-gateway.md#conflicts-and-interrupted-creates) stops recovery.
- A failed read of a Lambda signing configuration or a Worker's serving version no longer makes the function or Worker appear deleted. Check the provider error before retrying.
- After throttling, Notation repeats the checks for a KV key or current R2 settings before retrying the write.
- If an interrupted [queue consumer](docs/providers/cloudflare/queues.md#configure-the-consumer) create blocks a retry, verify which Worker owns the consumer before removing it.
- [Container recovery](docs/providers/cloudflare/containers.md#recovering-an-interrupted-application-create) checks both the application name and Durable Object namespace.

### Calling the provider APIs directly

The AWS and Cloudflare `Client.Curl` layers now require `notation.Lock`. Use `notation.Lock.Unused` only outside a locked deployment. Cloudflare `read`, including `worker_script.read` and `worker_subdomain.read`, needs `std.tasks.Tasks`. `notation.cloudflare.account_token.roll` returns a `notation.Secret`. Keep it wrapped until the operation that sends it.
