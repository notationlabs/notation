# @notation/cloudflare

## 0.46.0

### Minor Changes

- 716b377: **Most of the new resources weren't tested against the real AWS or Cloudflare.** They only follow the provider's documentation, and are marked **Untested**. Some entries below call a resource Untested that a later live test covers. The docs page of each service has the current status.

  Before you upgrade, read the notes of `@notation/core` for this version. Everyone who deploys an app has to upgrade all `@notation/*` packages together, CI included, and you can't go back after the first deploy.

- a6413e4: Declare more Cloudflare resources. All of them are **Untested**, so deploy refuses to replace them:

  - `AccessCustomPage`, `AccessMcpServer` and `AccessMcpPortal`
  - `AccountUserGroup` and `AccountSsoConnector`
  - `DevicesProfile`

  `AccessCustomPage` and `AccountUserGroup` also have a Blood version.

- 950adaa: Add 15 Cloudflare resources. `firewall.FirewallZoneAccessRule` is tested against Cloudflare. The others are untested, so plan and deploy refuse to replace them:

  - `apiShield.ApiShieldSchema`, `apiShield.ApiShieldTokenConfiguration` and `apiShield.ApiShieldUserLabel`
  - `cache.CacheOriginCloudRegion`
  - `dns.DNSCustomNameserver` and `dns.DNSNameserverSet`
  - `healthchecks.HealthCheck`
  - `loadBalancers.LoadBalancerMonitorGroup`, `loadBalancers.LoadBalancerPool` and `loadBalancers.UserLoadBalancerPool`
  - `mtlsCertificates.MtlsCertificate`
  - `notifications.NotificationPolicy`
  - `ssl.SSLHostnameTlsSetting`
  - `webAnalytics.WebAnalyticsRule`

  `ApiShieldSchema`, `DNSNameserverSet` and `LoadBalancerMonitorGroup` also have a Blood version.

- 4ef00d5: Add these Cloudflare resources:

  - `AiGatewayDynamicRoute` chooses a model for each request to an AI Gateway.
  - `AiGatewayProviderKey` lets an AI Gateway use a provider's key from the Secrets Store.
  - `MagicTransitGreTunnel`, `MagicTransitRoute`, `MagicTransitSiteWan` and `MagicTransitSiteLan` connect your network to Cloudflare.
  - `StreamLiveOutput` forwards a live broadcast to another platform.
  - `CloudforceOneMonitoredDomain` watches a domain for leaked credentials.

  All except `AiGatewayDynamicRoute` are **Untested**. They only follow Cloudflare's documentation, and deploy refuses to replace them.

  `AiGatewayDynamicRoute` and `AiGatewayProviderKey` have a Blood version.

- b0f033d: `FirewallUserAgentRule`, `EmailRoutingRule`, `PagesDomain`, `MtlsCertificate` and `NotificationPolicy` are no longer **Untested**. Their docs say what the live tests cover.

  Deploy can now replace some of them. It still refuses a replacement that would do harm:

  - `PagesDomain`, because the website wouldn't be available at the domain for a while.
  - `EmailRoutingRule`, because Cloudflare could reject mail.
  - `MtlsCertificate`, because Cloudflare would delete the private key.
  - `FirewallUserAgentRule` with another `ZoneId`, because requests that it blocks could reach the old zone.

  `--override-loss-protection` allows the first three, but a new `ZoneId` or account stays refused.

  These faults are fixed:

  - Deploy refuses to change a `FirewallZoneLockdown` that is paused or has a `Priority`. Before, Cloudflare's update turned a paused rule on, which blocks visitors, and removed the priority. Declare a second rule with the new values instead.
  - Deploy no longer changes a firewall access rule or a user agent rule again each time if its `Notes` or `Description` has a quote or an `&`.
  - Deploy no longer changes an `EmailRoutingRule` again each time if its address has a capital letter.
  - Deploy no longer changes a `NotificationPolicy` with a webhook again each time. It also waits for Cloudflare to show a new or changed policy.

  The fixes of the firewall rules also apply to their Blood versions.

- 0dfeea2: Declare the public hostnames of a Cloudflare tunnel with `TunnelConfiguration`. It has no Blood version.
- dc71d68: Manage Cloudflare zones and rulesets:

  - `zones.ZoneSetting` sets one setting of a zone, such as `min_tls_version`. The zone keeps the value when you remove the resource.
  - `rulesets.ZoneRuleset` has the rules of a zone in one phase, such as firewall, redirect or cache rules. Deploy refuses to take over, change or delete rules that it didn't make.
  - `zones.Zone` adds a domain to your account. Deploy refuses a domain that is in the account already, and deletes one only with `AllowDelete: true`.
  - `zones.ZoneHold` turns the hold of an Enterprise zone on or off.
  - `rulesets.AccountRuleset` has the rules of an account.

  `Zone`, `ZoneHold` and `AccountRuleset` are **Untested**. They only follow Cloudflare's documentation, and deploy refuses to replace them. None of the five has a Blood version.

- e3e667d: An update of these Cloudflare resources now keeps the settings that your code leaves out, such as a description that someone added in the dashboard. Before, many updates removed them, and the plan didn't show it:

  - Access MCP portals and servers
  - API Shield user labels
  - device posture rules, device profiles and digital experience tests
  - Email Security allow policies, blocked senders, domains and trusted domains
  - Gateway traffic profiles
  - health checks, load balancer monitors and load balancer pools
  - Magic Transit GRE tunnels, routes, site LANs and site WANs
  - notification policies
  - issue automations
  - vulnerability scanner target environments
  - leaked credential detections
  - waiting rooms

  Deploy reads the resource before the update, and sends these settings back. It still removes a setting that you delete from your code. It doesn't send back a setting that can contain a secret, or that Cloudflare doesn't return in full. An update that changes the type of a monitor, a posture rule or a notification policy also leaves out the settings that depend on the type. The description of each resource names these.

  If Cloudflare refuses a setting that deploy sent back, the error names it. Set it in your code then.

  A load balancer monitor without a `MonitorType` now has the type `http`, which is Cloudflare's default. The plan shows it if someone has changed the type in the dashboard.

- f0ee922: Deploy now refuses an update that would remove a setting that your code never had, if the setting can limit access. Before, the update removed a limit that someone added in the dashboard, often without showing it in the plan. The error names the setting. Add it to your code, or remove it in the dashboard. Until then, deploy can't change the resource. If plan shows the setting as drift, deploy also fails when your code hasn't changed.

  - `AccessPolicy` and `AccessApplicationPolicy`: `Exclude` and `Require` rules, approvals, the session duration and the connection rules. Deploy still removes an `Exclude` or `Require` rule from a policy that denies.
  - `AccessGroup`: `Exclude` and `Require` rules.
  - `AccessApplication`: the allowed login methods, a shorter session duration, destinations, target criteria, linked policies that deny and the cookie settings. Deploy still removes a linked policy that gives access.
  - `AccessMcpPortal` and `AccessMcpServer`: `SecureWebGateway`.
  - `AccountToken`: the IP ranges, the expiry, the not-before time and policies that deny.

  If you remove a limit from your code, deploy still removes it.

### Patch Changes

- Deploy creates a Cloudflare certificate again if someone deleted it outside deploy and Cloudflare still returns it with the status `deleted`. This applies to `SSLCertificatePack`, `SSLKeylessCertificate`, `SSLOriginPullCertificate`, `SSLHostnameOriginPullCertificate` and `SSLOriginTrustStoreCertificate`.
- Updated dependencies [e12fd29]
- Updated dependencies [78ac7d1]
- Updated dependencies [8cacdee]
- Updated dependencies [7e45222]
- Updated dependencies [60a39d2]
  - @notation/core@0.46.0
  - @notation/resource@0.46.0
  - @notation/build@0.46.0
  - @notation/std@0.46.0
  - @notation/utils@0.46.0

## 0.45.0

### Minor Changes

- 1c3647e: Add `access.AccessApplication` and `access.AccessApplicationPolicy` to `@notation/cloudflare/resources`. An application puts a Cloudflare Access login in front of hostnames, private addresses, Workers, infrastructure targets or a SAML service, and uses the reusable policies in `Policies`. An `AccessApplicationPolicy` belongs to one application, as an infrastructure application needs. Deploy changes both in place. It never takes over an existing application, and refuses to replace one, because everyone could reach the origin in between. The API token needs the Access: Apps and Policies Write permission.
- be3eef6: Add `dataLocalization.DataLocalizationPrefixBinding` to `@notation/cloudflare/resources`. It limits the traffic of your own IP addresses to the data centers of a region. It is untested, so deploy refuses to replace it. A Blood app declares the same resource with `notation.cloudflare.data_localization_prefix_binding`. The API token needs the DLS: Write and IP Prefixes: Write permissions.
- ce7007b: Add five resources to `@notation/cloudflare/resources`: `observability.ObservabilityIssueAutomation`, `workersForPlatforms.DispatchNamespace`, `pipelines.PipelinesPipeline`, `pages.PagesDomain` and `images.ImagesVariant`. They are **Untested**, so deploy refuses to replace them. A Blood app declares the same pipeline with `notation.cloudflare.pipelines_pipeline`.
- be3eef6: Add `digitalExperience.DigitalExperienceTest` and `digitalExperience.DigitalExperienceRule` to `@notation/cloudflare/resources`. They manage the tests that devices with the Cloudflare One Client run, and the users and devices that run them. They are untested, so deploy refuses to replace them. A Blood app declares the same resources with `notation.cloudflare.digital_experience_test` and `notation.cloudflare.digital_experience_rule`. The API token needs the Cloudflare DEX Write permission.
- be3eef6: Add the namespace `dlp` to `@notation/cloudflare/resources`, for Cloudflare Data Loss Prevention. It has `DLPCustomPromptTopic`, `DLPDataClass`, `DLPDataTag`, `DLPEmailRule`, `DLPProximityWordValidator`, `DLPSensitivityLevel` and `DLPWorkerValidator`. They are untested, so deploy refuses to replace them. A Blood app can declare all of them except `DLPWorkerValidator`. The API token needs the Zero Trust Write permission.
- f57f81e: Add `emailSecurity` and `emailRouting` to `@notation/cloudflare/resources`. `emailSecurity` manages the domains that Cloudflare Email Security protects, with allow policies, blocked senders, content policies, trusted domains, TLS restrictions and URL ignore patterns. Deploy asks for approval before it deletes a protected domain. `emailRouting.EmailRoutingRule` forwards, drops or hands a Worker the mail for an address. These resources are **untested**, so deploy refuses to replace them. A Blood app can declare the allow policies, blocked senders, trusted domains, TLS restrictions and URL ignore patterns. The API token needs the Cloud Email Security: Write permission for Email Security, and Email Routing Rules Write for routing rules.
- 50a897c: Add 12 resources for Cloudflare's network services to `@notation/cloudflare/resources`. All of them are **Untested**, so deploy refuses to replace them.

  - `addressing`: `AddressingRegionalHostname` and `AddressingServiceBinding`
  - `dns`: `DNSInternalView`
  - `dnsFirewall`: `DnsFirewallCluster`
  - `magicTransit`: `MagicTransitBgpFilterProfile`, `MagicTransitCf1Site` and `MagicTransitTcpProtectionPrefix`
  - `secondaryDns`: `SecondaryDnsAcl` and `SecondaryDnsTsig`
  - `smartShield`: `SmartShieldSchedule`
  - `tunnels`: `TunnelWarpConnector` and `TunnelWarpConnectorHostname`

  Deploy never takes over an existing resource. A delete of a cluster, an internal view, a Cloudflare One site or a Mesh node needs approval. A Blood app can declare every one of these resources except `AddressingRegionalHostname`, `DnsFirewallCluster`, `MagicTransitCf1Site` and `SmartShieldSchedule`.

- 7b532bd: Add resources for seven Cloudflare services to `@notation/cloudflare/resources`. They are all **Untested**. They only follow Cloudflare's documentation, and deploy refuses to replace them.

  - `apiShield.ApiShieldTokenRule`
  - `cloudforceOne.CloudforceOneSkill`
  - `customPages.CustomPagesAccountAsset` and `customPages.CustomPagesZoneAsset`
  - `intel.IntelSinkholeIngress`
  - `vulnerabilityScanner.VulnerabilityScannerCredentialSet`, `vulnerabilityScanner.VulnerabilityScannerCredential` and `vulnerabilityScanner.VulnerabilityScannerTargetEnvironment`
  - `waitingRooms.WaitingRoom` and `waitingRooms.WaitingRoomEvent`
  - `web3.Web3ContentListEntry`

  A Blood app can declare all of them except the custom pages and the waiting rooms.

- 8344c9e: Add `ssl` to `@notation/cloudflare/resources`. Its nine classes manage certificate packs, keyless certificates, certificate signing requests, client certificates, Origin CA certificates, origin pull certificates and the origin trust store of Cloudflare. They are untested, so plan and deploy refuse to replace them. A Blood app can declare five of them. The API token needs the SSL and Certificates Write permission.
- 2b070c5: Add `workersRouting.WorkersCustomDomain` to `@notation/cloudflare/resources`, which serves a host name with a Worker. Cloudflare adds the DNS record and the certificate. Deploy changes the Worker and the flags in place, and never takes over a host name that is already in use. The API token needs the Workers Scripts Write permission.

  Add `notifications.NotificationsWebhook`, which manages a URL that Cloudflare sends alerts to. Deploy changes the name and the headers in place, and outputs the `WebhookId`. It refuses to replace a webhook, because that would delete the ID that notification policies use. The API token needs the Notifications Write permission.

  Also add `hyperdrive.HyperdriveConfig`, which manages how Workers reach a Postgres or MySQL database through Hyperdrive. It is Untested, so Notation refuses to replace it.

- 4f51a23: Add the namespace `devices` to `@notation/cloudflare/resources`, for devices that run the Cloudflare One Client. It has `DevicesDeploymentGroup`, `DevicesIpProfile`, `DevicesManagedNetwork`, `DevicesPostureRule`, `DevicesTunnelHostname` and `DevicesWarpSubnet`. They are untested, so deploy changes them in place but refuses to replace them. A Blood app can declare all of them except posture rules. The API token needs the Zero Trust Write permission, and Cloudflare One Networks Write for subnets.
- 4f51a23: Add `gateway.GatewayTrafficProfile`, `gateway.GatewayProxyEndpoint` and `gateway.GatewayPacFile` to `@notation/cloudflare/resources`. They manage reusable expressions for Gateway policies, proxies for browsers, and the files that tell browsers which proxy to use. They are untested, so deploy changes them in place but refuses to replace them. A Blood app can declare them too. The API token needs the Zero Trust Write permission.
- c77f057: Add 11 **Untested** resources to `@notation/cloudflare/resources`. They follow Cloudflare's documentation, and deploy refuses to replace them. `loadBalancers` has `LoadBalancer`, `AccountLoadBalancer`, `LoadBalancerMonitor` and `UserLoadBalancerMonitor`. `firewall` has `FirewallAccountAccessRule`, `FirewallUserAccessRule`, `FirewallUserAgentRule` and `FirewallZoneLockdown`. `pageRules.PageRule`, `pageShield.PageShieldPolicy` and `wafDetections.LeakedCredentialDetection` each manage a rule of a zone. A Blood app can declare all of them except the two load balancers.
- 3645978: Add `pages.PagesProject` to `@notation/cloudflare/resources`, which manages a Cloudflare Pages project with its build settings, variables, secrets and bindings. Deploy changes them in place and keeps settings that the config doesn't have. It never takes over an existing project, and it refuses to replace one, because that would delete its deployments. The API token needs the Pages Write permission.

  Also add `pipelines.PipelinesSink`, which writes the events of a pipeline to files in an R2 bucket or to an Iceberg table. It is Untested, so Notation refuses to replace a sink.

- 5be82ba: Add six classes to `@notation/cloudflare/resources`:

  - `realtime.RealtimeSfuApp` manages a Cloudflare Realtime SFU app. Notation doesn't output its secret. The API token needs the Realtime permission.
  - `aiSearch.AiSearchNamespace` manages an AI Search namespace and its public endpoint. It never takes over an existing namespace. The API token needs the AI Search Write permission.
  - `aiSearch.AiSearchToken`, `stream.StreamLiveInput`, `stream.StreamWatermark` and `moq.MoqRelay` are **Untested**. They only follow Cloudflare's documentation, and deploy never replaces them.

  A Blood app can declare four of them, with `realtime_sfu_app`, `ai_search_token`, `stream_watermark` and `moq_relay` of `notation.cloudflare`.

### Patch Changes

- Updated dependencies [72634d9]
- Updated dependencies [4b14242]
  - @notation/resource@0.45.0
  - @notation/core@0.45.0
  - @notation/build@0.45.0
  - @notation/std@0.45.0
  - @notation/utils@0.45.0

## 0.44.0

### Minor Changes

- d6853d2: Add `access.AccessGroup` to `@notation/cloudflare/resources`, which manages a set of Access rules that several policies share. Deploy changes the name and the rules in place, and outputs the `GroupId`. It refuses to replace a group, because that would delete the ID that policies use. The API token needs the Access: Groups Write permission.

  Also add these Untested resources. Notation refuses to replace them.

  - `access.AccessTag`, `access.AccessCertificate`, `access.AccessApplicationCa`, `access.AccessIdpFederationGrant` and `access.AccessUserPopulation`
  - `accounts.AccountOauthClient`, `accounts.AccountResourceGroup` and `accounts.AccountUserGroupMember`

  A Blood app declares some of them with `access_certificate`, `access_idp_federation_grant`, `access_user_population`, `account_oauth_client` and `account_resource_group` of `notation.cloudflare`.

- 44266f7: Add `lists.RulesList` to `@notation/cloudflare/resources`, which manages a Cloudflare list of IP addresses, redirects, hostnames or ASNs. Notation doesn't manage the items of the list. Deploy changes the description in place and never takes over an existing list. It refuses to replace a list, because that would delete its items. A Blood app declares the same resource with `notation.cloudflare.rules_list`. The API token needs the Account Filter Lists Edit permission.
- 8587ebe: Add `gateway.GatewayList` to `@notation/cloudflare/resources`, which manages a list of hostnames, URLs, email addresses, IP addresses or other values for Cloudflare Gateway and Access policies. Deploy changes the name, description and items in place, and outputs the `ListId`. It refuses to replace a list, because that would delete the ID that policies use. The API token needs the Zero Trust Write permission.
- 0220e20: Add `infrastructureTargets.InfrastructureTarget` to `@notation/cloudflare/resources`. It manages the servers that users reach through Cloudflare Access for Infrastructure, by IP address or by hostname. Deploy changes a target in place, and replaces it when its `TargetType` changes. It never takes over an existing target. The API token needs the Zero Trust Write permission.
- 7ff4a66: Add `webAnalytics.WebAnalyticsSite` to `@notation/cloudflare/resources`, which manages a website in Cloudflare Web Analytics. Set `Host` for a website that Cloudflare doesn't proxy, or `ZoneTag` for one that it does. The output `Snippet` is the HTML that measures a page. Deploy never takes over the existing site of a zone, and it refuses to replace a site, because that would delete its token and analytics. The API token needs the Account Settings Write permission.

### Patch Changes

- Updated dependencies [cda7995]
  - @notation/core@0.44.0
  - @notation/build@0.44.0
  - @notation/std@0.44.0
  - @notation/resource@0.44.0
  - @notation/utils@0.44.0

## 0.43.1

### Patch Changes

- 1cf1b76: Use version 0.16.0 of `@notation/durable`. If your project also depends on `@notation/durable`, update it to the same version, because TypeScript doesn't accept a mix of the two.
- Updated dependencies [1cf1b76]
  - @notation/core@0.43.1
  - @notation/build@0.43.1
  - @notation/std@0.43.1
  - @notation/resource@0.43.1
  - @notation/utils@0.43.1

## 0.43.0

### Minor Changes

- cf72fdb: Add `aiGateway` to `@notation/cloudflare/resources`, for Cloudflare AI Gateway. `AiGateway` manages a gateway, `AiGatewayPolicy` its policies, `AiGatewayModelAlias` its model aliases, `AiGatewayCustomDomain` its hostnames and `AiGatewayDataset` its datasets. `AiGatewayCustomProvider` and `AiGatewayCustomProviderCost` manage a custom provider of the account and the prices of its models. Deploy refuses to take over an existing gateway, and refuses an update that could delete a gateway's logs. A Blood app declares policies and datasets with `notation.cloudflare.ai_gateway_policy` and `ai_gateway_dataset`. The API token needs the AI Gateway Write permission.
- 5bf87da: Add `magicTransit` to `@notation/cloudflare/resources`, for Cloudflare Magic Transit and Magic WAN. It has classes for sites, site ACLs, NetFlow configurations, Cloudflare One site ramps, redundancy groups, endpoint health checks, DNS and TCP protection rules, TCP protection filters and allowlist prefixes. The classes are untested, because Notation's test account doesn't have the product. Deploy changes them in place where Cloudflare allows it, and refuses to replace them. The API token needs the Magic Transit Write or Magic WAN Write permission, and DDoS Protection Write for the protection classes.
- 69957b2: Add `tunnels.Tunnel`, `tunnels.TunnelVirtualNetwork`, `tunnels.TunnelRoute` and `tunnels.TunnelHostnameRoute` to `@notation/cloudflare/resources`. They manage Cloudflare tunnels, and the private address ranges and hostnames that the tunnels serve. Deploy changes them in place and never takes over an existing one. It refuses to replace a tunnel or a virtual network, because that would delete its ID. A Blood app declares the same resources with `notation.cloudflare.tunnel` and the functions beside it. The API token needs the Cloudflare Tunnel Write permission.
- 08055c6: Add `flagship.FlagshipApp` to `@notation/cloudflare/resources`, which manages a Cloudflare Flagship app, a container of feature flags. A new name renames the app in place. Deploy refuses to replace an app, because that would delete its flags. The API token needs the Flagship Write permission.
- 29df919: Add `flagship.FlagshipFlag` to `@notation/cloudflare/resources`, which manages a feature flag of a Cloudflare Flagship app, with its variations and targeting rules. Deploy changes a flag in place, and sets back a flag that was changed outside notation. A new `Key` creates the new flag before it deletes the old one. Create fails when the app already has a flag with the key.
- 2450dcb: Add `pipelines.PipelinesStream` to `@notation/cloudflare/resources`, which manages a stream of Cloudflare Pipelines. A stream receives events over HTTP or from a Worker. Deploy changes its HTTP and Worker binding settings in place, and refuses to replace a stream, because that would delete its buffered events. The API token needs the Pipelines Write and Workers R2 Storage Write permissions.
- c42036c: Add `queues.QueuesEventSubscription` to `@notation/cloudflare/resources`, which sends events of a Cloudflare service, such as the completed instances of a workflow, to a queue. Deploy changes the name, the queue and the events in place, and sets back a subscription that was changed outside notation. Create fails when the workflow or the Worker already has a subscription.
- abdd3a6: Add `turnstile.TurnstileWidget` to `@notation/cloudflare/resources`, which manages a Cloudflare Turnstile widget. Deploy changes a widget in place and outputs its `Sitekey`. It refuses to replace a widget, because that would delete the sitekey and secret. The secret isn't an output, so copy it from the Cloudflare dashboard. The API token needs the Turnstile Sites Write permission.

### Patch Changes

- 7265dd1: Refuse a `Description` of an `ArtifactsRepository` that has an unpaired surrogate, such as half of an emoji. Cloudflare stores other characters in its place.
- f2f64cb: Bring `DNSRecord` up to date with its blueprint:

  - Deploy no longer updates an `HTTPS` or `SVCB` record each time when its `value` has a port with leading zeros, or a numbered key with a space, a semicolon or a character outside ASCII. The same goes for a `CERT` record whose certificate has tabs or line breaks.
  - Values that Cloudflare refuses now fail before deploy calls Cloudflare, such as a quoted `TXT` record with an open quote, a digest that isn't hexadecimal, a certificate that isn't Base64, or a service parameter with a key in upper case.

- 6d5a0a9: Fix deploys that dropped a config key called `__proto__` without an error, such as a tag with that name. The provider now receives the key, and plan shows a change to it.

  A contribution to a map can now also set a key such as `constructor`, which failed before with a conflict. A tag or a map entry with such a name is now removed from a Lambda function, a log group or an API Gateway resource when config no longer sets it.

- 48e8565: Fix deploys that failed when Cloudflare's reads were behind a change of a `QueueConsumer`. The deploy now reads a new consumer again when the first read doesn't find it. A replace no longer fails with `already has a consumer` when Cloudflare still lists the consumer that it just deleted. A deploy also waits when Cloudflare doesn't find the queue of a new consumer yet.
- 0d2d35f: Bring the R2 resources up to date with their blueprints:

  - `R2PublicAccess` no longer fails a deploy when Cloudflare still shows the r2.dev domain as off after turning it on. The deploy that turns it on now waits 30 seconds, so that the next one doesn't read it as off.
  - `R2LifecycleRule` no longer fails a deploy when Cloudflare answers the read after the create that the new bucket doesn't exist.
  - `R2LifecycleRule` refuses a negative `MaxAge` in `DeleteObjectsTransition`. Cloudflare accepts it, but then uploads to the bucket and listings of its objects fail.
  - `R2BucketLockConfiguration` refuses a rule `Id` with an unpaired surrogate, which Cloudflare fails to store in some locations.
  - `R2EventNotification` tries again when Cloudflare refuses rules because another write for the queue ran at the same time.
  - `R2CustomDomain` says to delete the DNS record when the zone already has one for the domain. Before, the deploy failed with "R2 custom domain was not found".
  - `R2CustomDomain` says that `Enabled` may have changed when Cloudflare refuses an update because of a cipher name.
  - `R2Bucket` says what to delete when Cloudflare refuses to delete a bucket that has incomplete multipart uploads or event notification rules.

- 56df8d5: Bring `AccountToken` up to date with its blueprint. An update with a policy that maps a resource to an empty map now fails before deploy sends it to Cloudflare. Before, Cloudflare refused the update but still applied its other changes, such as a new name or new IP ranges.
- 21a8722: Fix a `VectorizeMetadataIndex` deploy that failed with `max number of metadata indexes reached` when Cloudflare had already created the metadata index as the tenth of its index, but didn't list it yet. The messages for a metadata index that already exists, and for an index that is full, now say to wait until Cloudflare no longer lists the deleted one.
- 5e6f427: Bring `WorkerScript` and `WorkerSubdomain` up to date with their blueprints. A plan or deploy right after a change of a Worker's logs, Logpush, tail consumers or preview URLs no longer reports the old setting as drift, for up to 4 seconds.
- e7513aa: Bring `WorkersRoute` up to date with its blueprint. A `Pattern` whose host name ends in a dot, such as `example.com./*`, now fails before deploy calls Cloudflare, which refuses it.
- cc19db1: Refuse more inputs of `Workflow`, `$workflow` and `WorkflowsScriptTriggers` that Cloudflare refuses, before a request sends them:

  - A number outside 1 to 7 for a day of the week in a cron expression, such as `0`. Cloudflare counts from 1 for Sunday to 7 for Saturday.
  - A line break in a cron expression.
  - More than 5 triggers with the same repository event of Artifacts and different filters.
  - A number or a boolean for `namespace` or `repo_name` in the filter of `cf.artifacts.repo.created`.

- Updated dependencies [6d5a0a9]
- Updated dependencies [73444a8]
  - @notation/utils@0.43.0
  - @notation/resource@0.43.0
  - @notation/core@0.43.0
  - @notation/std@0.43.0
  - @notation/build@0.43.0

## 0.42.0

### Minor Changes

- ce7c99e: **If you use a Cloudflare state store and come from v0.40.0 or earlier, upgrade to v0.41.0 first.** This version can't open a store that v0.40.0 or earlier used last. With v0.41.0, run `notation state deploy`, then `notation plan` for each stage that shares the store. After that, upgrade to this version. If you skipped v0.41.0, the store stops with an error and its data stays as it was. Run `notation state deploy` with v0.41.0 to go on.

  Upgrading from v0.41.0 needs no other step than `notation state deploy`. State in a local file isn't affected.

### Patch Changes

- ce7c99e: A deploy of a container application no longer fails when Cloudflare returns its rollout without steps.
- Updated dependencies [ce7c99e]
  - @notation/core@0.42.0
  - @notation/build@0.42.0
  - @notation/std@0.42.0
  - @notation/resource@0.42.0
  - @notation/utils@0.42.0

## 0.41.0

### Minor Changes

- a4fa6f9: **A deploy that deletes data now needs your approval.** This can stop a CI job that worked before. `deploy` lists what would be lost, such as the messages in a queue, and asks. If it can't ask, it changes nothing, exits with code 3 and prints a command with `--approve <code>`. The code approves only that list, for that app and stage. `notation destroy` works in the same way, and asks before it deletes anything.

  Pass `--yes` to go on without a question, for example in a job that removes preview stages. `watch` never deletes data.

  `deployApp` and `destroyApp` have an `approval` option. Without it, they refuse to delete data. Pass the `approval` from `reviewApp`, or `"all"`.

  Each resource class has to set `deletes` to the name of the data that a delete loses, such as `"messages"`, or to `false`:

  ```ts
  const queue = resource<QueueSchema>({
    type: "aws/sqs/Queue",
    provider: "@notation/aws/resources",
    deletes: "messages",
  });
  ```

- 72038fd: Notation saves the AWS account and region of a stage. `plan`, `deploy` and `destroy` stop before they read or change a resource if `AWS_REGION` or the AWS credentials point to another place. Before, a deploy in another region created a second copy of the resources, and a destroy forgot the original ones.

  A stage from an earlier release gets its account and region from the ARNs in its state. If a record has no ARN and the other records don't help, pass `--confirm-target <account>/<region>` after you have checked where the resource is. If an earlier release already deployed a stage in several regions, run `destroy` in each listed account and region, starting with any retired instances.

  An earlier CLI ignores the saved account and region, so update it on every machine and update `@notation/aws` in each TypeScript project. The Blood CLI needs a new state store for a stage with AWS resources: update `@notation/cloudflare`, let the active deploys of every stage finish, and run `notation state deploy`.

  With the Blood CLI, the TypeScript classes that call the clients of `@notation/aws` stay in the AWS account that the login check found. A profile that switches accounts during `plan`, `deploy` or `destroy` now stops the command. Before, a class of the app could create, change or delete a resource in the other account.

- a4fa6f9: `plan`, `deploy` and `destroy` check the login of each provider that the app uses, before they create or change anything. They print the account and the region, or the command that fixes the login. Deploy loads the app before it creates a state store, so a missing login no longer leaves a new store behind.
- 272d06d: Use `d1.D1DatabaseTags` and `queues.QueueTags` from `@notation/cloudflare/resources` to manage tags on D1 databases and queues. Grant Tag Write and declare all tags for a resource together. Notation refuses to take over existing tags.
- a4fa6f9: Plans, events and error messages don't contain the values of sensitive params any more. JSON has `{ "$hidden": true }` in their place. A field can also hide only a part of its value with `sensitive: { path: ["Variables", "*"] }`.

  `PlanNode.params` is absent if Notation can't load the class of a resource, because it can't tell which values are secret.

- a4fa6f9: For a short time after an update, `plan` and `deploy` ignore a field that the provider still returns with its old value. They used to report it as drift. SQS, for example, can return the old value for up to a minute.
- a4fa6f9: Every resource ID now starts with its provider and product. `sqs-queue:orders` is `aws:sqs-queue:orders`, and a KV namespace with the ID `orders` is `cloudflare:kv-namespace:orders`. Resources of different providers or types can now have the same name in your code.

  The first deploy or destroy renames the IDs in the state. It doesn't change or replace any resource. After that, an earlier version of the CLI refuses to work with the app. Its error message says to destroy the stack. Don't do that. Upgrade the CLI instead.

  Use the new IDs in `--replace`, `--credential` and `--override-loss-protection`, and in scripts that read JSON output.

  If you share state, update the CLI on every machine and CI job before the first deploy with this version.

  If you run your own dispatcher with the embedded runtime, a worker on this version can continue an execution that version 0.40 started. See the note about that.

- a4fa6f9: `plan`, `deploy`, `destroy` and `watch` have new output. A plan shows each changed field with its old and new value, says what happens to the old copy of a replaced resource, and lists changes that lose data last. A deploy shows one row for each change, says what it waits for, and ends with the result and the public URLs. An error appears once, with the call that failed and the place in your code.

  `notation status` lists what is deployed, from the saved state.

  `notation plan` works before the state store exists.

  `deployApp` and `destroyApp` return the result of the run. The JSON events have a time, and `reconciler.resource.finished` and `reconciler.run.finished` say what happened to each resource and to the whole run. Plan nodes have `changes` and `group`, and a resource class can set `publicUrls`.

- 72038fd: **Upgrade shared state before planning.** Pause CI and watchers and let deploys and destroys finish across all stages that share the Worker. Update the CLI and Notation packages together on every machine. Keep the account, Worker, Durable Object namespace, URL and original token. The token must be a single nonblank line. SQLite needs no upgrade.

  Run `notation state deploy` once with the updated TypeScript CLI. For an external store, update the Worker in place with `@notation/cloudflare/coordinator` (default handler, `State` and the `StateEnv` type). Check `notation plan` for each stage before restarting jobs.

  The coordinator checks lock ownership on each resource write. New clients refuse the v0.40.0 coordinator. The old TypeScript CLI can still write without the new provider checks and can downgrade the Worker.

  Changing stores does not move records. If only the local database on this machine has records for the stage, plan, deploy, watch and destroy stop. Keep using that database to keep the resources. If both stores have records, the CLI warns and uses only shared state.

- 7fb2796: The Cloudflare state store uses `@notation/durable` 0.13, which writes fewer rows. After `notation state deploy`, the next command that connects to a deployment in the store moves its saved state to a new table layout. An interrupted deploy can still be finished.

  Connect to every deployment with this version before you use a later minor version of `@notation/durable`, which can no longer read the earlier layout.

- c1e4e2d: `$worker` and `worker()` can bind a `D1Database`, a `Queue`, a `VectorizeIndex` and an `ArtifactsNamespace`. `env` then has the types `D1Database`, `Queue`, `Vectorize` and `Artifacts`. `WorkerScript` accepts the binding types `d1`, `queue`, `vectorize` and `artifacts`.
- 2b20866: Add `$workflow` to `@notation/cloudflare/workers`, which declares a Cloudflare workflow next to its class. The Worker that binds it and exports the class runs it, and any other Worker can bind it. In `env`, its type is `Workflow` with the params of the class. `WorkerScript` accepts the binding type `workflow`.

### Patch Changes

- 72038fd: After Cloudflare rate limits a KV create or an R2 change that depends on a previous read, Notation checks the key or reads the current settings again before retrying.

  After a lost create reply, Notation checks the consumer type and Worker before accepting a queue consumer, and both name and Durable Object namespace before accepting a container application. If a consumer blocks a retry, remove it only after confirming the interrupted deploy created it.

- 72038fd: Stateful deployments check the lock before provider changes, including AWS retries through the Smithy Node transport, Docker builds, logins and pushes, and guarded 1Password creates. If another deployment takes the lock, requests already sent can still succeed. Check the affected resources before retrying. Stateless deploys take no lock.

  For custom providers, the reconciler checks global `fetch` requests except GET and HEAD and rejects automatic redirects on writes. With other clients, call `beforeChange` from `@notation/resource` and await it before each write attempt. For internal retries, pass the signal from `changeSignal` after the check.

  Hosts can install callbacks with `setBeforeChange` or scope checks to an operation with `guardChanges` from `@notation/reconciler`. Custom `DeploymentHoldLease` implementations must provide `renew` and `changeSignal`. Stopping a lease invalidates it locally.

- 72038fd: A failed delete keeps the resource in state. TypeScript providers can throw `ResourceDeletionRefusedError` when the provider definitely rejected a delete. If a read confirms the instance is still there, Notation clears the mark for that attempt.

  After an interrupted delete, plan treats provider-assigned IDs and computed outputs as uncertain. Deploy checks readable resources marked `pendingDelete` before reusing outputs, including through `~state`, even with drift detection off.

  If a replacement loses its reply and lookup returns the original key, Notation keeps both sets of dependencies so destroy can still remove resources in order. Switching engines preserves extra fields on resource records.

- 805b6ea: `--replace` now deletes a `KVValue` or `KVJsonValue` before recreating it at the same key. Expect a gap while the key is absent. Changing the key still creates the new value first. For classes with `replaceCreatesFirst` and no generated physical name, deploy deletes first when only `--replace` requires replacement, even if a mutable field changed.
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [a4fa6f9]
- Updated dependencies [77681bf]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [805b6ea]
- Updated dependencies [a4fa6f9]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
  - @notation/core@0.41.0
  - @notation/resource@0.41.0
  - @notation/std@0.41.0
  - @notation/build@0.41.0
  - @notation/utils@0.41.0

## 0.40.0

### Minor Changes

- 99af94a: Add `access.AccessPolicy` to `@notation/cloudflare/resources`, which manages a reusable policy of Cloudflare Access. Plan fails for a rule that the policy's decision can't have, and for an IPv4 address written as IPv6, which Cloudflare would store as a much larger range.
- 3f1c381: Add `artifacts.ArtifactsNamespace` to `@notation/cloudflare/resources`, which creates and deletes a Cloudflare Artifacts namespace. Cloudflare can't change a namespace, so deploy fails when its name or jurisdiction changes, unless you pass `--replace` and `--override-loss-protection`.
- 47365f1: Add `artifacts.ArtifactsRepository` to `@notation/cloudflare/resources`, which creates and deletes a Git repository in a Cloudflare Artifacts namespace. Cloudflare can't change a repository, so deploy fails when its config changes, unless you pass `--replace` and `--override-loss-protection`. When a namespace is replaced, each of its repositories needs both flags too.
- 74d0ea4: Declare apps in Blood and run either Blood or TypeScript declarations with either deployment engine. Keep existing resource IDs, SQLite records and shared state when switching. Blood users install the native CLI and simulator with `blood/install.sh`, and apps fetch the package `notation` from Git.

  Lambda updates preserve unchanged credentials and keep secret values out of state. EventBridge `once` schedules require a whole UTC minute between 1970 and 2199.

- ca84d89: Add `d1.D1Database` to `@notation/cloudflare/resources`, which creates a Cloudflare D1 database and manages its read replication. Deploy fails when the account already has a database with the name, and refuses a change of name or jurisdiction, because it would delete the database's data. The API token needs the D1 Edit permission.
- 9ee638c: Add `queues.QueueConsumer` to `@notation/cloudflare/resources`, which connects a Cloudflare queue to a Worker with a `queue` handler, or lets HTTP clients pull its messages. It manages the dead-letter queue, batches, retries and concurrency. Deploy fails when the queue already has a consumer that notation didn't create, and `notation plan` refuses a setting that the type of consumer doesn't have. A deploy of a `queues.Queue` no longer fails when Cloudflare doesn't find the new queue straight away.
- 5031841: Add `queues.Queue` to `@notation/cloudflare/resources`, which creates a Cloudflare queue and manages its name, delivery delay, pause and message retention. Deploy fails when the account already has a queue with the name, and refuses a change of jurisdiction, because it would delete the queue's messages. An `r2.R2EventNotification` can take its `QueueId` from the queue. The API token needs the Queues Edit permission.
- 69e34be: Add `r2.R2BucketLockConfiguration` to `@notation/cloudflare/resources`, which sets the lock rules of an R2 bucket. Deploy fails when the bucket already has lock rules that notation didn't create, and refuses two rules with the same `Id`, because Cloudflare can silently store only one of them.
- 8eb8e8a: Add `r2.R2BucketTags` to `@notation/cloudflare/resources`, which sets the tags of an R2 bucket. Deploy fails when the bucket already has tags that notation didn't set, and `notation plan` refuses a bucket outside the `default` jurisdiction, because Cloudflare doesn't allow tags there. The API token needs the Tag Write permission.
- d85e314: Add `r2.R2Catalog` to `@notation/cloudflare/resources`, which turns on Basin Catalog, an Apache Iceberg REST catalog, for an R2 bucket. It can store the API token with which Cloudflare maintains the catalog's tables. Deploy fails when the bucket already has a catalog that notation didn't enable, and never deletes a catalog that has namespaces or tables. The API token of the deploy needs the Workers R2 Data Catalog Write permission.
- bc042c4: Add `r2.R2CorsPolicy` to `@notation/cloudflare/resources`, which sets the CORS policy of an R2 bucket. Deploy fails when the bucket already has a policy that notation didn't create, and refuses origins that Cloudflare accepts but never matches, such as `https://example.com/`.
- 8bf853d: Add `r2.R2EventNotification` to `@notation/cloudflare/resources`, which sends messages to a Cloudflare queue when the objects of an R2 bucket change. It takes the ID of the queue, such as the `QueueId` of a `queues.Queue`. Deploy fails when the bucket already has rules for the queue that notation didn't set, and `notation plan` refuses rules that overlap.
- 83b0e35: Add `r2.R2LocalUploads` to `@notation/cloudflare/resources`, which turns on local uploads for an R2 bucket. Deploy fails when they are already on and notation didn't turn them on, and `notation plan` refuses a bucket outside the `default` jurisdiction, because Cloudflare doesn't allow local uploads there.
- e67c337: Add `workflows.WorkflowsScriptTriggers` to `@notation/cloudflare/resources`, which sets the event triggers of a Worker. A trigger names an event, such as a push to an Artifacts repository, and the workflows that it starts. Deploy fails when the Worker already has triggers that notation didn't set.

### Patch Changes

- e037054: Upgrade to `@notation/blueprints-cloudflare` 0.14 and `@notation/blueprints-core` 0.2.2. The client recognises more errors of DNS records and Workers routes.
- 01bc47f: Upgrade to `@notation/blueprints-cloudflare` 0.15, which adds D1 and Queues, and `@notation/blueprints-aws-eventbridge` 0.5.
- a4f965b: Upgrade to `@notation/blueprints-cloudflare` 0.16, which adds Flagship.
- Updated dependencies [74d0ea4]
- Updated dependencies [e037054]
  - @notation/core@0.40.0
  - @notation/resource@0.40.0
  - @notation/build@0.40.0
  - @notation/std@0.40.0
  - @notation/utils@0.40.0

## 0.39.1

### Patch Changes

- Updated dependencies [7a55602]
  - @notation/core@0.39.1
  - @notation/build@0.39.1
  - @notation/std@0.39.1
  - @notation/resource@0.39.1
  - @notation/utils@0.39.1

## 0.39.0

### Minor Changes

- 62ecf0f: Add `dns.DNSRecord` to `@notation/cloudflare/resources`, which creates, updates and deletes a DNS record of a Cloudflare zone. Deploy fails when the zone already has an identical record, and never takes that record over.
- e97c610: Add `vectorize.VectorizeIndex` to `@notation/cloudflare/resources`, which creates and deletes a Cloudflare Vectorize index. Cloudflare can't change an index, so deploy fails when its name, description or config changes, unless you pass `--replace` and `--override-loss-protection`.
- e197713: Add `vectorize.VectorizeMetadataIndex` to `@notation/cloudflare/resources`, which creates and deletes a metadata index of a Cloudflare Vectorize index, so that queries can filter by a metadata property. Deploy waits until Cloudflare has processed the change. It fails when the property or its type changes, unless you pass `--replace` and `--override-loss-protection`.
- 6154baa: Add `workersRouting.WorkersRoute` to `@notation/cloudflare/resources`, which sends the requests for a URL pattern of a zone to a Worker. Deploy fails when the zone already has a route with the pattern.
- 4b79c26: Add `workflows.Workflow` to `@notation/cloudflare/resources`, which creates, updates and deletes a Cloudflare workflow. Deploy updates the workflow whenever it deploys a new version of the workflow's Worker. A change of its name or jurisdiction would delete its instances, so deploy refuses it unless you pass `--replace` and `--override-loss-protection`. `WorkerScript` has a new output `VersionId`, the version that serves the Worker's traffic.

### Patch Changes

- a9679c8: Stop a first deploy from taking over an existing KV namespace that has the same title as a new `kv.KVNamespace`. A later `notation destroy` would have deleted that namespace and its keys. Deploy now fails, as the docs say.

  If a deploy stops after Cloudflare creates a namespace and before notation records it, the next deploy also fails, and `notation destroy` doesn't delete the namespace. Delete it at Cloudflare and deploy again.

- 4b79c26: Fix `notation plan` for a Worker whose code comes from `bundle()`. It failed with `The "path" argument must be of type string` when the bundle's source had changed.
  - @notation/build@0.39.0
  - @notation/core@0.39.0
  - @notation/resource@0.39.0
  - @notation/std@0.39.0
  - @notation/utils@0.39.0

## 0.38.0

### Patch Changes

- 4278629: `AccountToken` fails with Cloudflare's error when Cloudflare refuses to create the token, for example for an IP range that is not valid. It used to say that the token may have been created.
- Updated dependencies [34fbf20]
  - @notation/core@0.38.0
  - @notation/build@0.38.0
  - @notation/std@0.38.0
  - @notation/resource@0.38.0
  - @notation/utils@0.38.0

## 0.37.0

### Minor Changes

- ba443db: Cloudflare `stateStore()` users can keep their existing configuration. Notation now saves a generated token after creating the Worker and before publishing its first version. Retry an interrupted setup with the same command.

  Custom `ManagedStateStore` implementations must replace `check` and `provision` with `declare({ app, expect })`. Return the URL output reference and a read-only `read()` method. Check the expected version and route status before writing, or require an unpublished endpoint when `expect` is `null`.

### Patch Changes

- Updated dependencies [ba443db]
  - @notation/core@0.37.0
  - @notation/resource@0.37.0
  - @notation/build@0.37.0
  - @notation/std@0.37.0
  - @notation/utils@0.37.0

## 0.36.0

### Minor Changes

- 97b31eb: **Breaking change:** `notation.config.ts` now requires `state`. To keep using an existing local database, import `sqlite` from `@notation/core/config` and set `state: sqlite()`. Switching to a new store does not migrate deployment history. Notation will treat existing resources as new.

  `create-notation` now configures a managed Cloudflare store using `stateStore` from `@notation/cloudflare/services`. On first deploy, `notation deploy` finds or creates the store and offers to commit its verified URL. Run `notation state deploy` to provision the store before deploying the app or to upgrade the store independently. For a separately managed store, set `state: { url, token }` with a credential reference for `token`.

- 97b31eb: Set `state: false` in `notation.config.ts` to run `notation deploy` without a state store. Import resources from `@notation/std/stateless` and `@notation/cloudflare/stateless` to deploy files, Workers and KV directly against live provider state. Embedded callers can use `deployStatelessApp`.

  Run only one deployment at a time against the same resources. Stateless deployments take no lock and leave resources in place when you remove them from code.

- 97b31eb: Pass `secrets.Dotenv`, `secrets.ApiCredential` or `secrets.Secret` from the respective `/stateless` exports of `@notation/std`, `@notation/1password` or `@notation/infisical` to `stateStore` as `token`. The Cloudflare service contributes a generator through `StatelessSecret.contribute({ initialValue })`. Notation generates and saves a token only when both the store and the credential are missing. Pass a source's `.credentials.value` instead for read-only access.

  In a stateless app, use `initialValue` to initialise a missing credential from a generator or another credential. `secrets.Dotenv` also accepts `value` to follow changes to a source on each deploy. Stateless deployments now fetch fields from the same 1Password item together.

### Patch Changes

- Updated dependencies [97b31eb]
- Updated dependencies [97b31eb]
- Updated dependencies [97b31eb]
  - @notation/core@0.36.0
  - @notation/resource@0.36.0
  - @notation/std@0.36.0
  - @notation/build@0.36.0
  - @notation/utils@0.36.0

## 0.35.0

### Patch Changes

- Updated dependencies [db559b5]
  - @notation/resource@0.35.0
  - @notation/core@0.35.0
  - @notation/std@0.35.0
  - @notation/build@0.35.0
  - @notation/utils@0.35.0

## 0.34.0

### Minor Changes

- 9f168f2: These outputs are now immutable, following the blueprints that prove that no update changes them: `Api.ApiEndpoint`, `SecretsStoreSecret.SecretId`, and `R2PublicAccess.Domain` and `Url`. `~state` can read them, and plan no longer shows a possible replace of a resource that reads one of them while the resource that has it is updated.

### Patch Changes

- @notation/core@0.34.0
- @notation/std@0.34.0
- @notation/build@0.34.0
- @notation/resource@0.34.0
- @notation/utils@0.34.0

## 0.33.0

### Patch Changes

- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
  - @notation/resource@0.33.0
  - @notation/core@0.33.0
  - @notation/std@0.33.0
  - @notation/build@0.33.0
  - @notation/utils@0.33.0

## 0.32.1

### Patch Changes

- @notation/build@0.32.1
- @notation/core@0.32.1
- @notation/resource@0.32.1
- @notation/std@0.32.1
- @notation/utils@0.32.1

## 0.32.0

### Patch Changes

- 99c1dac: A new `Name` for an `AccountToken` now renames the token in place, where it used to replace the token, and a token renamed in the dashboard is renamed back on the next deploy.

  `AccountToken` refuses to create a token whose `ExpiresOn` has passed, before it calls Cloudflare, which would create the token already expired and unreadable. A policy that maps a resource to an empty map now fails the create with a message saying what to change, where Cloudflare answered with a server error that made the outcome unknown.

  When Cloudflare refuses a token call because of the deploy token's permissions, the error now says that `CLOUDFLARE_API_TOKEN` needs Account API Tokens: Edit on the account in `CLOUDFLARE_ACCOUNT_ID`.

  A policy that names a permission group that a token can't be granted, which Cloudflare marks as not selectable, now fails before the create with a message naming the group, where Cloudflare's refusal didn't name it.

  A `Name` that is only whitespace now fails validation, as Cloudflare doesn't keep it. A token renamed to only whitespace in the dashboard is renamed back on the next deploy.

- 99c1dac: `AccountToken` no longer deletes the account's tokens that have its name. Before each create, and after a create whose outcome was unknown, deploy deleted every token with the generated name, including tokens that another deployment or a person made, since Cloudflare allows two tokens with the same name. Now a create with an unknown outcome fails the deploy with an error that names the token, and the next deploy creates the token again. If the failed create made a token, delete it in the Cloudflare dashboard.
- 99c1dac: `KVValue` and `KVJsonValue` check that a create wrote the key from the key list, so a create no longer fails for up to a minute because Cloudflare cached a 404 for the key.

  `SecretsStoreSecret` waits until a new or updated secret is active. Its `Name` must use the characters Cloudflare accepts, which are ASCII letters, digits, `-`, `_`, `[`, `\`, `]`, `^` and `` ` ``, so an app or stage name with other characters now fails validation. Its `Value` must be 1 to 65,536 bytes.

  A `KVValue` or `KVJsonValue` key with a NUL, a line feed or a carriage return now fails validation, as Cloudflare refuses it in the calls that write, read and delete the key.

- 99c1dac: A container application's create waits out Cloudflare's short refusal (1606) after its Worker's upload, and fails with a clear message when the name is taken or the namespace already has an application.

  `MaxInstances` now accepts 0. A region list of only ME, OC and AFR is no longer refused. `instance_type`, `network`, `regions` and `jurisdiction` now accept only the values Cloudflare takes, and `vcpu` must be at least 1. A registry's `Kind` no longer accepts `default`, which Cloudflare refuses on create.

  `$durableObject`'s container `instanceType` is now typed with the instance types Cloudflare accepts, in place of any string.

  A change to a container application's `Configuration` now waits for its rollout to finish, so the deploy ends with the new configuration in place. It fails, naming the application and the rollout and giving the reason Cloudflare reports for the rollout's unfinished step, when the rollout hasn't finished after 10 minutes, such as when the new instances never become healthy.

  A container application's create no longer waits when Cloudflare lists no Durable Object namespace for its class, or when Cloudflare refuses the namespace as not container-enabled (1607). It fails straight away, naming the class and the Worker when the namespace is missing.

  A container application's create no longer skips Durable Object namespaces marked with `dispatch_namespace` when it looks up the namespace of its class, as no evidence shows Cloudflare marks them that way.

- 99c1dac: A KV namespace title is now limited to 512 Unicode code points, as Cloudflare counts it, so a title of emoji that fits is no longer refused. A KV key's length is now counted the way Cloudflare percent-encodes it, so keys containing characters such as `+`, `&` or `:` that fit are no longer refused.
- 99c1dac: A deploy that creates an R2 bucket, or creates it again, and then a resource that depends on it no longer fails while Cloudflare still answers that the new bucket doesn't exist, which it can do for a few seconds after the create. The create of an `R2LifecycleRule`, `R2PublicAccess` or `R2CustomDomain`, and the update of an `R2LifecycleRule` or `R2CustomDomain`, now try again every 2 seconds while it does, until deploy's attempts run out, which takes about a minute with the default of 30 attempts. After that they fail as before.
- 99c1dac: Adding an `R2PublicAccess` back seconds after deploy turned the access off no longer fails with "already has public access". For a few seconds after a change, Cloudflare can read a bucket's r2.dev access as it was, so the create now reads again every 2 seconds while the access reads as on, and turns it on at the first read that shows it off. It still fails, as before, when the access reads as on for 40 seconds.
- 99c1dac: A Worker whose default export is a `WorkerEntrypoint` class with only RPC methods now deploys. Cloudflare refused its upload with "The uploaded script has no registered event handlers. (10068)", because the default export had no event handler, such as `fetch`, and no named export was a class or a function. The bundle of a `$worker`, or of `bundle()` with `platform: "workerd"`, now also exports a default-exported class by its name, such as `export { Github }`. When the module already exports another value under that name, the class takes the name with a suffix, such as `Github_1`.
- 99c1dac: Deploy no longer takes over a Worker that notation didn't create: when a Worker with the name already exists, the create fails with a message saying so, where it used to overwrite the Worker's code.

  A Worker's secrets are now kept from one version to the next by inheriting them from the deployed version, and a secret that config no longer sets is gone from the next version without a separate delete. Deleting a Worker that another Worker sends its logs to as a tail consumer now gets the same handling as its other references.

  A deploy no longer fails when Cloudflare briefly reports the version it just deployed as not found: the read after a create or an update now tries again, for up to about 20 seconds.

  After a create or an update deploys a version, deploy now waits, for up to about 20 seconds, until Cloudflare finds the Worker and lists the version as deployed, so that it records the new version rather than the previous one, and doesn't fail when the list of a new Worker's deployments isn't found yet. A Worker that is gone is still reported as not found when deploy checks for drift.

  A Worker's workers.dev URL on an account with no workers.dev subdomain now fails with Cloudflare's own error, where it used to explain how to set one up. Deleting a Worker no longer counts a Worker that uses it as the outbound Worker of a dispatch namespace among the references that stop the delete. When a Durable Object namespace moves to another Worker, deploy no longer skips the namespaces of Workers in dispatch namespaces.

- Updated dependencies [99c1dac]
- Updated dependencies [99c1dac]
  - @notation/utils@0.32.0
  - @notation/build@0.32.0
  - @notation/core@0.32.0
  - @notation/std@0.32.0
  - @notation/resource@0.32.0

## 0.31.0

### Patch Changes

- Updated dependencies [2fac64b]
  - @notation/core@0.31.0
  - @notation/build@0.31.0
  - @notation/std@0.31.0
  - @notation/resource@0.31.0
  - @notation/utils@0.31.0

## 0.30.0

### Minor Changes

- 91cae50: Add `r2.R2CustomDomain`, which serves an R2 bucket's objects at a host name in one of the account's zones. It takes `Domain`, `ZoneId`, `Enabled`, `MinTLS` and `Ciphers`, and outputs `ZoneName` and `Status`. The deploy waits up to 10 minutes for the domain's certificate to become active. Deploy fails when the domain is already attached to a bucket, and when `MinTLS` is removed from the config, since Cloudflare can't remove it. Cloudflare answers a wildcard domain, and a cipher name that it doesn't support, with the internal error 10001, and fails it on every attempt. Deploy fails at once on that error, and names those causes.

### Patch Changes

- 91cae50: The R2 resources call Cloudflare through the `R2` client of `@notation/blueprints-cloudflare`, and act on each error as its blueprint describes it. `R2Bucket` now tries a create again while Cloudflare blocks a name that was deleted less than a minute ago. A create fails at once when Cloudflare answers it with an error after which Cloudflare has made no change (as recorded in the blueprint).

  An error of an R2 call has Cloudflare's message. Deploy prints the method, the path that the request was sent to, the status and Cloudflare's code below it, such as `Cloudflare GET /accounts/123/r2/buckets/photos (status 403, code 10000)`. The path names the bucket or the domain that failed. A rate-limited R2 call is tried again after 5 seconds, and keeps Cloudflare's message.

  The error that asks for `CLOUDFLARE_API_TOKEN` no longer says that the token needs only the Workers Scripts: Edit permission. It says that the token needs the permissions of the resources that the deploy changes.

- 91cae50: `R2Bucket` follows the R2 bucket blueprint at 2.5.0. `BucketName` accepts at most 63 characters, since Cloudflare refuses a name of 64. `LocationHint` accepts each region in uppercase too, such as `"WNAM"`, and `"auto"`, which lets Cloudflare choose.
- Updated dependencies [047890f]
- Updated dependencies [54814df]
- Updated dependencies [91cae50]
- Updated dependencies [91cae50]
  - @notation/resource@0.30.0
  - @notation/core@0.30.0
  - @notation/build@0.30.0
  - @notation/std@0.30.0
  - @notation/utils@0.30.0

## 0.29.0

### Minor Changes

- 4a3ebb3: Add `r2.R2LifecycleRule`, which manages one lifecycle rule of an R2 bucket and keeps the bucket's other rules, and `r2.R2PublicAccess`, which turns on public access through the bucket's r2.dev domain.
- aee1729: `$worker` and `worker()` take `observability`, to turn on Workers Logs with an optional `headSamplingRate`, `logpush`, to send trace events to the account's Logpush jobs, and `tailConsumers`, a function that returns the Workers that receive the Worker's tail events. `headSamplingRate` must be from 0 to 1, and set only with `enabled: true`. `WorkerScript` takes the matching params `Observability`, `Logpush` and `TailConsumers`, sends them in the upload, and reads back each one that the params set. Each upload sends all three settings, and turns off an option that the params leave out. A Worker declared with `$worker` or `worker()` sets all three params, so a setting changed in the dashboard shows as drift and deploy sets it back. The first deploy after the upgrade updates each Worker, to record the new params. That deploy turns off Workers Logs, Logpush and tail consumers that were set in the dashboard or by wrangler. Add each setting that you want to keep to config before that deploy. A Worker in a gradual rollout must finish the rollout before that deploy. Each Worker has a `scriptName` output, the name that deploy gives the Worker in Cloudflare, which `wrangler tail` takes.

### Patch Changes

- Updated dependencies [d657c95]
  - @notation/resource@0.29.0
  - @notation/build@0.29.0
  - @notation/core@0.29.0
  - @notation/std@0.29.0
  - @notation/utils@0.29.0

## 0.28.1

### Patch Changes

- Updated dependencies [b20b20f]
  - @notation/core@0.28.1
  - @notation/build@0.28.1
  - @notation/std@0.28.1
  - @notation/resource@0.28.1
  - @notation/utils@0.28.1

## 0.28.0

### Minor Changes

- c88e275: `ContainerApplication` takes `Constraints`, and the `container` of a `$durableObject` takes `constraints`, to choose where the containers run: `regions`, such as `["WEUR"]`, and `jurisdiction`, which is `eu`, `us` or `fedramp`. Plan fails for a list of only the limited-capacity regions `ME`, `OC` and `AFR`, and for a region that is not in the jurisdiction. A change to the constraints updates the application without a rollout. Deploy sets back a change to them made outside notation. See [#172](https://github.com/notationlabs/notation/issues/172).

### Patch Changes

- Updated dependencies [b9606bb]
  - @notation/core@0.28.0
  - @notation/std@0.28.0
  - @notation/build@0.28.0
  - @notation/resource@0.28.0
  - @notation/utils@0.28.0

## 0.27.1

### Patch Changes

- 34ce581: `ContainerImage` retries a create when the registry can't be reached. When `docker login` or `docker push` fails with a network error, such as `net/http: timeout awaiting response headers`, or with a 500, 502, 503, 504 or one of Cloudflare's 520–524, create throws `ResourceCreationUnknownError`. The same happens when a Cloudflare API request in create fails on the network or with a 5xx. The reconciler then reads the tag from the registry. If the image is there, deploy records it without pushing again. If not, deploy calls create again, which builds from Docker's cache and pushes only the layers that the registry doesn't have. Deploy makes up to 10 such attempts, 1 second apart, and a read of the tag that fails on the network also counts as one. After the last one, the deploy fails. A push that the registry rate limits is retried after 5 seconds, up to 30 times. A push that the registry refuses, such as `denied`, still fails the deploy.

  The error of a failed Docker command no longer holds layer progress lines such as `076cba098ace: Waiting`. It holds the end of stdout, then the end of stderr, so the reason for the failure comes last. The CLI no longer prints the output again as an `output` property after the error.
  - @notation/core@0.27.1
  - @notation/std@0.27.1
  - @notation/build@0.27.1
  - @notation/resource@0.27.1
  - @notation/utils@0.27.1

## 0.27.0

### Minor Changes

- 229c1e2: A Worker can bind a Worker Loader with `workerLoader()`, from `@notation/cloudflare/workers`: `bindings: () => ({ LOADER: workerLoader() })`. In the Worker, `env.LOADER` is a `WorkerLoader`, which runs code that the Worker receives at runtime in a new isolate. The binding has no resource, so deploy creates and deletes nothing for it. It needs no compatibility flag.

### Patch Changes

- @notation/build@0.27.0
- @notation/core@0.27.0
- @notation/resource@0.27.0
- @notation/std@0.27.0
- @notation/utils@0.27.0

## 0.26.0

### Minor Changes

- 5436b53: Output refs are typed as refs (RFC 0027). `resource.outputRef(key)` returns an `OutputRef<T>`, `resource.credentials.<name>` a `CredentialRef<T>`, and `resource["~state"].outputRef(key)` a `StateRef<T>`. A ref used as a string, such as `new URL(queue.url)`, now fails the type check. `outputRef` no longer removes `undefined` from an optional output.

  - `@notation/resource` exports the types `Input<T>`, `DeepInput<T>`, `Resolved<T>`, `ResolvedValues<T>` and `Derived<T>`, and `text`, `all` and `map` to compute with refs: `` text`${queue.arn}-*` ``, `api.url.map((url) => new URL(url).host)`. `isDerived` checks whether a value is a derived value. Plan shows a derived value once its refs are known, and only its own path is unknown before then. A resource's `config` and `contribute` take `DeepInput` of the params. `text` and `all` are marked `@resource`, so a function bundle that calls them fails to build.
  - Each ref has a `kind`: `"output"`, `"credential"` or `"state"`. `StateOutputRef` is removed: a `~state` ref has the kind `"state"`. `isCredentialRef` and `isStateRef` check the kind. `outputRef(key)` throws for a credential key: use `credentials.<key>`.
  - `deriveParams` receives config, and the config of its dependencies, with their refs filled in. At plan, reading an unknown ref in config throws `PendingOutput`. So does reading a credential that plan expects deploy to rotate. Reading a value in config that is a ref to the resource's own physical name, or a credential, throws, at plan and at deploy. A `deriveParams` that annotates `deps` types it as `ResolvedDependencies<Deps>`. A helper that `deriveParams` calls with `deps.x`, and that types its argument as a resource instance type such as `WorkerScriptInstance`, must type it as `ResolvedDependency<WorkerScriptInstance>` instead, because the type of `deps.x` leaves out the instance's private members. `@notation/resource` exports `ResolvedDependency`. Each entry of `deps` is now a view of the dependency, an object whose prototype is the dependency, at plan and at deploy, so `deps.x === x` is false. Before, deploy passed the instance. The `config` of each view is a copy, so a change to `deps.x.config` doesn't change `x.config`.
  - `contribute` takes a `~state` ref only where the value can be `undefined`, because the ref resolves to `undefined` when state has no record. A contribution can leave out a field of an object, but not an item of an array: `DeepPartial` keeps the items of an array required, and so does the type of the items that `collect` receives. A `collect` rule can declare items narrower than that, and `contribute` takes the declared type. A read result (`Result<S>`) is typed with `DeepPartial` too, so the items of an array in a read result are now required too. A Worker script's `Bindings` and `DurableObjectTransferSources` take whole items, where they took any value, and a Lambda role policy's `PolicyDocument` takes whole statements.
  - `contribute(fn, { deps })` is deprecated, on a resource and on `kvJson()`. Contribute values with `text`, `map` or `all` instead. At deploy, the function receives the config of its deps with their refs filled in, as at plan. Its `deps` is typed as `ResolvedDependencies<Deps>`.
  - A `map` function that returns a promise, a function, or an object that is not a plain object or an array, such as a `URL` or a `Date`, fails, at any depth.
  - `OutputRefStringError` names `text` and `map` as the fix.
  - `@notation/aws`: `queue.arn`, `queue.url`, `bus.arn` and `bus.name` are `OutputRef<string>`. A dead-letter queue's `queue` and a `PolicyStatement`'s `Resource` take `Input<string>`. A `$lambda`'s `env` is `EnvVars`, a `Record<string, Input<string> | CredentialRef<string>>`. `lambda.env()` and `LambdaEnv` give plain values, and a credential as a `string`. `lambda.env()` throws outside the function, where it returned the declared values, which can be refs. A test that imports a function's module and calls `env()` must resolve imports with the `notation-runtime` export condition. The role policy's params hold `ResolvedPolicyStatement`. `@notation/aws/lambda` exports the types `OutputRef`, `CredentialRef`, `Derived`, `Resolved` and `ResolvedValues`, which the type of a declaration names.
  - `@notation/cloudflare`: a Worker's binding takes `Input<string> | CredentialRef<string>`. An output ref or a derived value that isn't a credential binds as plain text, where it failed before. A Worker that binds a `~state` ref fails. A Worker can bind an R2 bucket whose `Jurisdiction` is a ref or a derived value, and plan shows that binding as unknown until the jurisdiction is known. `environmentVariables` of a container take `Record<string, Input<string>>`, and `kvJson()`'s `value` and `contribute` take `DeepInput`. When the `Condition`, `ExpiresOn` or `NotBefore` of an `AccountToken` holds an unknown ref, plan marks every param that config doesn't set as unknown. Before, only the path of the ref was unknown. `@notation/cloudflare/workers` exports the same types as `@notation/aws/lambda`, for the type of a Worker declaration.
  - `@notation/build`: `Bundle` types its config as plain values. The analysis of a module counts a tagged template, such as `` text`…` ``, as a call of its tag.

- c8f08a2: Infra code reads a Worker's URL while infra runs (RFC 0026). `$worker` and `worker()` return a value with `url`, an `OutputRef<string>` of the Worker's workers.dev URL, which config, a contribution or a binding takes, and `text`, `map` and `all` compute with: `` text`${api.url}/github/webhook` ``.

  - `@notation/resource` exports `deferredOutputRef({ resourceId, key, resolve })`, which makes a ref to an output of a resource that is created once the infra modules have loaded. The key and the ref's type come from the type of the resource that `resolve` returns. `OutputRef.resource` is a getter. For a deferred ref, its first read calls `resolve`, and a read while the modules load throws. Each ref has `resourceId`, which `OutputRefStringError` and the canonical form of a ref read, so neither finds the resource.
  - `@notation/cloudflare`: `url` is the same ref on each read, and is not enumerable, so a copy made with spread syntax has none. A resource that holds it depends on the Worker's `WorkerSubdomain`. For `url: false`, the type has no `url`, and a read throws. `url` is typed from the `url` option, and a `boolean` that isn't a literal gives `url`.
  - A Worker's plain text binding to an output ref or a derived value is a contribution to its script, as a service binding is. So a Worker can bind its own URL with `addBindings(api, { OWN_URL: api.url })`, and two Workers can bind each other's. On the first deploy, such a Worker is uploaded twice. Before, such a binding was in the script's config. An existing Worker that binds an output ref or a derived value is updated once on its first deploy after this release: those bindings are now contributions, so they come after the fixed bindings, in canonical order.
  - A container's `environmentVariables` can be a function, which is called once every infra module has loaded, so it can name the Worker that hosts the namespace. Annotate its return type, `Record<string, Input<string>>`, when it names a Worker that binds the namespace.
  - `@notation/build` parses an `outputs:` clause in the `@declaration` mark. A runtime build fails a module that reads a listed output of a declaration, such as `api.url` in Worker code, and names the file and line. The runtime `$worker` throws for a read that the build can't follow.

### Patch Changes

- Updated dependencies [fec8033]
- Updated dependencies [5436b53]
- Updated dependencies [c8f08a2]
  - @notation/core@0.26.0
  - @notation/resource@0.26.0
  - @notation/build@0.26.0
  - @notation/std@0.26.0
  - @notation/utils@0.26.0

## 0.25.0

### Minor Changes

- a54a8a4: `@notation/build/resources` exports `bundle()` and the `Bundle` resource. A bundle takes an entry and generated modules, and deploy builds it with Rolldown, with the build options of a `$lambda` or `$worker` bundle. Its params hold the hash of the file that it writes, and its outputs have the shape of a `std.fs.File`. `BundleLike` and `isBundle()` describe and recognise a bundle, including one from another installed copy of the package. Each build writes `dist/.bundles/<id>/inputs.json`, so a plan skips the build when no input has changed.

  - `lambda()` accepts a bundle built for `node` as its `code`, and calls `index.<handler>`. `@notation/aws` and `@notation/cloudflare` now depend on `@notation/build`.
  - `@notation/cloudflare/workers` exports `worker()`, which declares a Worker whose code is a bundle built for `workerd`. It binds the same values as `$worker`, and hosts a Durable Object namespace whose class the bundle's entry exports.
  - `notation watch` redeploys when a file that a bundle read changes, outside `node_modules`.
  - `@notation/build` exports `functionBuildOptions()`, the full Rolldown options of a function's bundle. The runtime builds of `notation compile` now run with the real path of the project root as their `cwd`. In a project whose root path is a symlink, the code of each existing `$worker` and `$lambda` changes once, because Rolldown writes paths in the output relative to `cwd`. The next deploy redeploys each of these functions once.

- cf72708: `$worker` takes `entrypoint`, the class that the module exports as its default. A Worker that binds it gets `Service<Class>` in `env` when the class is a `WorkerEntrypoint`, so its RPC calls are typed, and a `Fetcher` otherwise. `Worker` has a second type parameter for the class. The build fails when `entrypoint` is not the class that the module declares and exports as its default, or when the module declares the class after `$worker`.

  - `worker()` takes `entrypoint` as a marker from `entrypointType<typeof Class>()`, which `@notation/cloudflare/workers` exports. The build doesn't check the marker.
  - `addBindings(worker, bindings)` adds bindings to a Worker from `$worker` or `worker()` from other infra code. The Worker resolves them with its own bindings. `WorkerEnv` doesn't include them. It fails for a name that is bound twice, when it is called from an `onEvaluationEnd` callback, when no resource graph is being collected, and for a Worker from another resource graph.
  - A `@declaration` mark takes an `entryOption` clause, which names the option whose value must be the module's `entry` export.
  - `@notation/resource` exports `evaluationEnded()`, which is `true` once the collection has started to run its `onEvaluationEnd` callbacks, and `captureCallSiteLazily()`.
  - The build reads the name of a default-exported declaration, such as `export default function greeting() {}`. The infra build of a declaration module keeps such a function or class when the declaration uses it, where it dropped it before. The check for type-only exports counts the name as a value.

### Patch Changes

- Updated dependencies [a54a8a4]
- Updated dependencies [cf72708]
  - @notation/build@0.25.0
  - @notation/resource@0.25.0
  - @notation/core@0.25.0
  - @notation/std@0.25.0
  - @notation/utils@0.25.0

## 0.24.1

### Patch Changes

- 99eb8e8: The `id` option of `kvJson()`, `queue()`, `jwtAuthorizer()`, `api()`, `eventBus()`, `rule()`, `schedule()`, `lambda()` and `$lambda` takes an id built from another id. `NameSafe` and `IdOption` still check a string literal such as `"flags"` in full. A template literal type such as `${string}-config` now passes when its fixed parts hold only letters, digits, hyphens and underscores, so `${string}.config` is still a type error. Plain `string` now passes. The holes of a template and a plain string are checked when the resource is declared, as before.
- fd11fd3: `kvJson()` accepts a schema whose input has `unknown` or `any` at any depth, such as `v.looseObject()` or `v.objectWithRest(..., v.unknown())`, and a recursive JSON schema built with `v.lazy()`, which failed with "Type instantiation is excessively deep". A schema whose input isn't JSON is now a type error that names the key, such as `kvJson(): the input type of the schema must be JSON, but the key meta.at isn't`. `json()` bindings keep their check, which refuses `unknown`.
- Updated dependencies [99eb8e8]
- Updated dependencies [02ee5cd]
  - @notation/utils@0.24.1
  - @notation/resource@0.24.1
  - @notation/core@0.24.1
  - @notation/std@0.24.1

## 0.24.0

### Minor Changes

- cfd0daf: `cloudflare.secretsStore.SecretsStoreSecret` takes its value from a credential only, in `Value`, which is required. `ValueFrom` and `StageScoped` are removed. Deploy names the secret `<app>--<stage>--<resource id>-<8 hex characters>`, cut to 255 characters, so config can't set `Name`. Delete always deletes the secret. `cloudflare.tokens.AccountToken` is named in the same way, cut to 120 characters.

  Each entry of `cloudflare.workers.WorkerScript`'s `Secrets` is a credential, such as `source.credentials.value`. State holds a marker for each one. A create sends every secret. An update sends only the secrets whose credential has a new version, and Cloudflare keeps the others.

  `$worker`'s `bindings` takes a credential, which it binds as a `secret_text` binding (a `string` in the handler), and a `SecretsStoreSecret`, which it binds as a `secrets_store_secret` binding (a `SecretsStoreSecret` in the handler). `$worker` fails for an output ref that is not a credential.

  `secret()`, `accountToken()`, `workerSecret()`, `secretsStore.bind()`, `BindableSecret`, `SecretsStoreGroup` and the `@notation/cloudflare/secrets-store` and `@notation/cloudflare/tokens` entry points are removed. Declare a `SecretsStore`, an `AccountToken` and a `SecretsStoreSecret` from `@notation/cloudflare/resources` in their place.

  A drift update compares credentials with the read of the remote, so it receives the value of a credential that the remote lost, such as a Worker secret deleted outside notation. A read can return the credential markers of the params that it received.

- 386a2a9: `kvJson()` in the new `@notation/cloudflare/kv` entry point declares a JSON document in a KV key, with a `schema` option. It returns a `KVJsonGroup` with `schema`, `value` and `contribute`. Any infra module can add object keys to the document with `contribute`, and the parts merge as a Lambda's `Environment` does. Plan and deploy check the merged document against the schema before they write it. Each contribution is typed as a `JsonPartial` of the schema's input.

  `cloudflare.kv.KVJsonValue` in `@notation/cloudflare/resources` is the resource that `kvJson()` declares. Its `Value` param is a JSON value, written with sorted keys. Its validator refuses a value that `JSON.stringify` would change, such as `NaN`, a `Date`, a sparse array or a nested `undefined`, an object key named `__proto__`, and a text of more than 25 MiB. A read of text that is not JSON, or JSON that the validator refuses, returns the text as a string, so plan shows an update rather than failing. Text too long to hold as a JSON string within 25 MiB reads as a short string that gives its length.

  `readKVJson(namespace, key, schema)` and `KVJsonError` in `@notation/cloudflare/workers` read a JSON document in a Worker. `readKVJson()` returns `undefined` for a missing key, and throws `KVJsonError` for text that is not JSON or a value that fails the schema.

  The `JsonValue` type of the KV API calls is replaced by `Json`, which `json()` bindings use. A pending write check of a `KVValue` now names the class in its message.

  `assertId`, `isNameSafe`, `ID_MAX_LENGTH`, `NameSafe` and `IdOption` move from `@notation/aws` to `@notation/utils`, and `@notation/aws` re-exports them. The error for a missing id no longer says that the id is the base of the AWS name.

### Patch Changes

- 8e240be: A resource class can set `readLagsCreate` in its meta when the provider can report a new resource as not found for a while after `create` returns. Deploy then reads the resource again after a create while the read throws `ResourceNotFoundError`, every 2 seconds, up to the operation attempt limit. Without the flag, that read still fails the create.

  `cloudflare.workers.WorkerScript` and `cloudflare.workers.WorkerSubdomain` set the flag, so a deploy no longer fails when Cloudflare reports a Worker or its workers.dev subdomain as not found straight after creating it. `WorkerScript`'s create no longer waits until it can read the new Worker, and its wait for the list of secrets treats a not-found list as listing no secrets.

- Updated dependencies [cfd0daf]
- Updated dependencies [386a2a9]
- Updated dependencies [8e240be]
- Updated dependencies [cfd0daf]
- Updated dependencies [386a2a9]
- Updated dependencies [cfd0daf]
  - @notation/core@0.24.0
  - @notation/resource@0.24.0
  - @notation/utils@0.24.0
  - @notation/std@0.24.0

## 0.23.0

### Minor Changes

- d1b66f5: `notation deploy --replace <id>@<hash>` replaces a resource whose params have not changed, as a changed param that forces replacement would. The hash is the resource's instance hash in the stage, so a command copied from another stage fails. `notation plan --replace <id>` plans the replace and prints the deploy command with the hash, and `plan --json` adds `instanceHash` to each node with a record. The R2 bucket and the KV namespace refuse a requested replace in `rejectChange`, and `--override-loss-protection <id>` turns that check off for a resource that `--replace` names. The request is saved with the execution, and a resume uses it.
- eddbf36: `$worker` sends a Worker's secrets in the upload of its code. `cloudflare.workers.WorkerScript` has a `Secrets` param, which maps each binding name to where its value comes from. Deploy reads each value and sends it as a `secret_text` binding. Every upload of a Worker reads every secret that has a source, so each source must be available on any deploy that changes the Worker. A secret without a source is sent only when the Worker doesn't have it. A secret that the Worker stops binding is deleted after the upload. A Worker's name is always generated.

  `cloudflare.workers.WorkerSecret` and `cloudflare.workers.WorkerScriptPlaceholder` are removed. A deployment that has these resources in its state is not migrated.

  Deploy fails, before it uploads, when a Worker is in a gradual rollout, as an upload ends the rollout.

  `PhysicalNameRule` no longer has `suppliable`.

### Patch Changes

- Updated dependencies [d1b66f5]
- Updated dependencies [eddbf36]
  - @notation/core@0.23.0
  - @notation/resource@0.23.0
  - @notation/std@0.23.0
  - @notation/utils@0.23.0

## 0.22.0

### Minor Changes

- 27ddfb5: A resource schema can declare a `credential` property, for a secret that the provider returns only from `create`, such as the value of an API token. Another resource takes it with `resource.credentials.<name>`, and its operations receive the value in their params. Deploy keeps the value in memory only: state, step results and events hold a marker in its place. When a resource that takes a credential needs its value and deploy no longer holds it, deploy calls the credential's `rotate` operation, or replaces the resource when it has none, and then updates every resource that takes the credential.

  `cloudflare.tokens.AccountToken` returns its value as the credential `Value`, and no longer writes a secret itself. It has no `StoreId` param, no `SecretId` output and no `store` dependency. `cloudflare.secretsStore.SecretsStoreSecret` takes either `ValueFrom` or the new param `Value`. `accountToken()` declares the token and a secret `secret:<id>` that takes its value.

  A stack that has an `accountToken()` gets a new token value on its first deploy with this version: deploy creates the secret resource, rolls the token, and writes the new value over the secret. The token keeps its ID.

  Cloudflare rejects the old value once the token is rolled. If that deploy fails after the roll and before it writes the secret, the secret holds a value that no longer works until a deploy succeeds. Run the first deploy with this version when a failed secret write can be fixed and the deploy run again quickly.

  `notation plan` shows each rotation, and a deploy that will fail because a credential has no `rotate` operation and deploy holds no value for it.

### Patch Changes

- Updated dependencies [524adee]
- Updated dependencies [27ddfb5]
  - @notation/core@0.22.0
  - @notation/resource@0.22.0
  - @notation/std@0.22.0
  - @notation/utils@0.22.0

## 0.21.0

### Minor Changes

- de720c2: `@notation/cloudflare/resources` exports `cloudflare/containers/ContainerImage`, which builds a container image with Docker and pushes it to the account's Cloudflare registry, `registry.cloudflare.com/<account>/<Repository>`.

  - `Context` is the build context directory, and `Dockerfile` defaults to `Dockerfile` in it. Both are relative to the project root. `BuildArgs` are passed to `docker build --build-arg`.
  - The output `Image` is the image pinned by its digest. Place `image.outputRef("Image")` in a `ContainerApplication`'s `Configuration.image`. The application then depends on the image.
  - The tag is the start of a SHA-256 of the files in the build context, the Dockerfile, the build args and the platform. When any of them changes, deploy replaces the image: it builds and pushes the image under the new tag, then rolls out the new digest to the application. Plan and deploy skip each `.git` directory when they hash the context, and don't read `.dockerignore`. Base images are not part of the hash.
  - Deploy runs `docker info`, `docker build --load --platform linux/amd64 --provenance=false`, `docker login` and `docker push`. Docker, with buildx, must be installed and running on the machine that deploys. `docker login` saves credentials in the user's Docker config that expire after 15 minutes.
  - Each read gets the tag's digest from the registry. A read requests short-lived pull credentials, so plan needs a token with the Containers: Edit permission. When the registry no longer has the tag, deploy builds and pushes the image again.
  - Delete leaves the image in the registry, because Cloudflare may still start instances from the old digest while a rollout of the new digest runs.

- f71b13d: `$durableObject` takes `container`, which runs a container for each object of the namespace. It sets the image (`context`, `dockerfile`, `buildArgs` and `repository`), `maxInstances`, and the size, environment variables and network of the containers. The hosting Worker's group then has a `ContainerImage` and a `ContainerApplication` for the namespace, and the Worker's upload sends the class in `containers`. The application is named `<app>-<stage>-<id>-<hash>`, as Cloudflare refuses a name with `--`. A namespace without `container` has no `container` key, so the params of a Worker that was deployed before this change stay the same.
- 3cf5a05: `@notation/cloudflare/resources` exports the resource `cloudflare/kv/KVValue`, which sets the value of one key in a Workers KV namespace. It depends on a `KVNamespace`, as `dependencies: { namespace }`.

  - `Key` is required, and is 1 to 512 bytes. A change to `Key` writes the new key, then deletes the old key at the end of the deploy. If the new key already exists, the deploy fails and the old key stays as it was.
  - `Value` is a string, and is stored as it is. To store JSON, pass `JSON.stringify(value)`. A change to `Value` writes the key again.
  - Create fails when the key already exists in the namespace, rather than overwrite it. KV is eventually consistent, so a key deleted in the last minute can still read as existing, and a key written elsewhere in the last minute may not be seen. Delete deletes the key.
  - Create waits while the KV calls report that the namespace doesn't exist, for up to about 60 seconds. A namespace that the same deploy created can be missing from them for a few seconds.
  - KV is eventually consistent. After a write, create and update read the key until it returns the written value, for up to about 60 seconds, and fail after that. A later deploy that reads an older value plans an update, which writes the value again.

- 1125cdc: A Worker can bind an R2 bucket, a KV namespace, a JSON value and a secret.

  - `$worker` bindings take an `R2Bucket` resource, a `KVNamespace` resource, a value from `json(value)` and a secret from `workerSecret()`. In `env`, these are an `R2Bucket`, a `KVNamespace`, the JSON value and a `string`. A Worker that binds a bucket or a namespace is uploaded after it.
  - `workerSecret({ id, source, key })` from `@notation/cloudflare/workers` declares a secret that a Worker binds as secret text. A source and a key are required. Deploy reads the value from the source each time it uploads the Worker. State records the source, the key and the source's version, and never the value. A new version from the source uploads the Worker again. For `env` and `dotenv`, that is every deploy.
  - `WorkerScript` takes `r2_bucket` and `json` bindings, and a `SecretBindings` param, which uploads each secret as a `secret_text` binding.

- ce4a9e1: A Worker's secrets are set with Cloudflare's secrets API for the Worker, before its code is uploaded, and `notation secret set` can set them.

  - `workerSecret({ id, source?, key? })` takes an optional source and key. The value comes from the source, or from the prompt when there is no source. `notation secret set` writes a Worker secret to each deployed Worker that binds it, and fails when none is deployed. `notation secret delete` deletes it from each of them.
  - The new `WorkerSecret` resource sets one secret of a Worker with Cloudflare's secrets API for the Worker. A Worker gets one for each Worker secret that it binds. It writes a sourced value when the source's version changes, and a value without a source only when the Worker doesn't have it. It deletes the secret when the Worker stops binding it.
  - The new `WorkerScriptPlaceholder` resource makes sure a Worker exists before its secrets are set. Deploy sets a Worker's secrets before it uploads the Worker's code, so the code never runs without them. A new Worker that binds a Worker secret is first uploaded as a placeholder that answers 503 and has the tag `notation-placeholder`. Then deploy sets its secrets, and then uploads its code, which removes the tag. A live Worker that gains its first secret keeps its name, and gets no placeholder upload. The placeholder refuses a Worker that exists without the tag, unless it is the Worker in state.
  - A deploy that stops at a secret without a source, such as in CI with no terminal, leaves only the placeholder live. `notation secret set` writes the value to the placeholder, and the next deploy uploads the code.
  - Destroy deletes a Worker first, which deletes its secrets with it, and then the placeholder if it still has the tag. If the Worker's delete fails, destroy stops there.
  - `WorkerScript` takes `ScriptName` in config, for a Worker created with the name of its placeholder. The name in its state record wins. Its create uploads over a Worker with the placeholder tag.
  - `WorkerScript` no longer takes the `SecretBindings` param, and no longer uploads secrets as `secret_text` bindings. Each upload keeps the Worker's `secret_text` bindings, so an upload never needs a secret's value. This also keeps a secret set with `wrangler secret put`, which an upload deleted before.

### Patch Changes

- Updated dependencies [c290823]
- Updated dependencies [ce4a9e1]
  - @notation/resource@0.21.0
  - @notation/core@0.21.0
  - @notation/std@0.21.0
  - @notation/utils@0.21.0

## 0.20.0

### Minor Changes

- b94c07e: The `cloudflare/tokens/AccountToken` resource has the params `Condition`, `ExpiresOn` and `NotBefore`. `Condition` holds the client IP ranges that may or may not use the token, and the times are ISO 8601 times in UTC. A change to any of them updates the token in place, and the token keeps its value. If the IP ranges are changed in the dashboard, deploy changes them back.

  `accountToken()` from `@notation/cloudflare/tokens` has the option `condition`. It has no option for an expiry time, because the token isn't rotated when it expires.

- dcfd909: `@notation/cloudflare/resources` exports two resources for Cloudflare Containers.

  - `cloudflare/containers/ContainerApplication` runs the containers of a Durable Object namespace. A change to `Configuration` starts a rollout that replaces the instances 25% at a time. The application depends on the `WorkerScript` that hosts the namespace, and `HostedNamespaceId` picks the namespace from the Worker's `DurableObjectNamespaces`. The Worker is deployed first. The create then looks up the namespace's ID in the namespaces that Cloudflare lists for the Worker, and tries again until the namespace is listed. Cloudflare sometimes reports a new application as not found for a second or two, so the create reads the application every 250 ms until Cloudflare finds it, for up to 15 seconds. A replaced Worker gets new namespaces, so deploy deletes the application first and creates it again after the Worker. Cloudflare merges a rollout's configuration with the current one, so for each key that is removed from `Configuration`, the rollout sends the value that a create without the key gives: no environment variables, the default network, the resources of the `lite` instance type, and a 2000 MB disk next to `vcpu` and `memory_mib`. `Configuration` takes `disk: { size_mb }`, which sets the disk size next to `vcpu` and `memory_mib`. The plan rejects `disk` next to an instance type, because an instance type sets its own disk size. It also rejects a disk size below 512 MB, which Cloudflare refuses. Cloudflare can't change an application's network mode, so the plan rejects a change to it. The read doesn't return the configuration. The application uses Cloudflare's `default` scheduling policy, under which the image is set on the application. The application name can't contain two consecutive dashes, start with a dash or a digit, or end with a dash, and the plan rejects such a name. A deploy soon after another may fail while the earlier rollout is still running.
  - `cloudflare/workers/WorkerScript` takes `container: true` on an entry of `DurableObjectNamespaces`, which declares the class as a container class in the upload. The upload sends it as `containers: [{ class_name }]`.
  - `cloudflare/containers/ContainerRegistry` gives Containers the credentials to pull images from a private registry. A change to the credentials replaces the registry.

  For now, containers can only be used through `@notation/cloudflare/resources`. The Durable Object namespaces that `$worker` and `$durableObject` declare never set `container`, so a `ContainerApplication` can't use them.

  The API token in `CLOUDFLARE_API_TOKEN` also needs the Containers permission.

- 0f3319f: `@notation/cloudflare/resources` exports the resource `cloudflare/kv/KVNamespace`, which makes a Workers KV namespace. `WorkerScript` takes a `kv_namespace` binding, which binds a namespace by its ID. Both are at the resource level only: `$worker` can't bind a namespace yet.

  - `Title` is required, and must be unique in the account. A change to `Title` renames the namespace. Create fails when the account already has a namespace with the title.
  - `Jurisdiction` is optional, and is one of `eu`, `fedramp` or `us`. Cloudflare sets it only when it creates the namespace, so plan fails when it changes.
  - The API token also needs the Workers KV Storage: Edit permission.

- 2da0583: `@notation/cloudflare/resources` exports the resource `cloudflare/r2/R2Bucket`, which creates an R2 bucket. A Worker can't bind a bucket yet.

  - Its key is the account, `BucketName` and `Jurisdiction`. Every request sends the `cf-r2-jurisdiction` header. Plan fails when the account, the name or the jurisdiction changes, because a replace would delete the old bucket first.
  - `StorageClass` is required, and a change to it is applied in place. `LocationHint` is only used when the bucket is created.
  - Create fails when a bucket with the name already exists. Delete fails with a clear message when the bucket still has objects.
  - The API token also needs the Workers R2 Storage: Edit permission.

- a9e3fe4: Secrets for Workers, part 1 of RFC 0017. Notation records where a secret is, and never its value.

  - `secret({ id, name })` from `@notation/cloudflare/secrets-store` declares a secret in the account's Secrets Store. Its name is `<app>--<stage>--<id>`, or `name` when it is set. Deploy writes its value from a source or a prompt; see the entry for part 2. Destroy deletes a secret with a stage-scoped name, and leaves a secret with an explicit `name`.
  - `accountToken({ id, policies })` from `@notation/cloudflare/tokens` declares an account-owned API token. Each policy names its permission groups as Cloudflare lists them, such as `Workers Scripts Write`. Plan looks up each group's ID, and the scope of the policy's resources picks the group of a name that has one group for each scope. When the token is created, its value is written to a secret with the token's name, `<app>--<stage>--<id>`, in the same step. A change to the policies updates the token, which keeps its value. If the secret is deleted, plan fails and says to rotate the token by changing its `id`. Destroy deletes the token and its secret. `CLOUDFLARE_API_TOKEN` needs the Account API Tokens: Edit permission.
  - `secretsStore.bind(secret)` from `@notation/cloudflare/workers` binds a secret or a token to a Worker as a `secrets_store_secret` binding. In the Worker, `env.NAME` is a `SecretsStoreSecret`, read with `await env.NAME.get()`. The Worker is uploaded after the secret.
  - Notation adds the account's Secrets Store as the resource `secrets-store`. It adopts the store if the account has one, and otherwise creates one named `default_secrets_store`. Destroy leaves the store. `CLOUDFLARE_API_TOKEN` needs the Secrets Store: Edit permission.
  - `@notation/cloudflare/resources` exports the resources `cloudflare/secrets-store/SecretsStore`, `cloudflare/secrets-store/SecretsStoreSecret` and `cloudflare/tokens/AccountToken`.

- a9e3fe4: Secrets take their values from sources, part 2 of RFC 0017. Notation writes a secret's value to its store, and never records the value.

  - `secret({ id, source, key })` from `@notation/cloudflare/secrets-store` takes its value from a source. `@notation/std/sources` exports `env`, which reads `process.env`, and `dotenv(path)`, which reads a `.env` file relative to the project root. `source` and `key` are given together. Each secret with a source has a `SourceValue` resource, `value:<id>`, which records the secret's id, the source's name, the key and a version. `env` and `dotenv` have no versions, so their secrets are written on every deploy. A source's `version` may return `undefined` for one key, which is then written on every deploy too. Plan and deploy fail when the source doesn't have the key.
  - A secret without a source takes its value from a hidden prompt, when deploy creates it. With no terminal, or with `--json`, deploy fails with the command that sets the secret. `notation watch` asks at each deploy that needs the value. Plan never asks, and notes that deploy will. A secret without a source that already exists is recorded without asking.
  - `notation secret set <id>` writes a secret's value, read from a hidden prompt or from stdin. `notation secret delete <id>` deletes a secret, and needs `--yes` without a terminal. Both refuse an API token's secret.
  - `SecretsStoreSecret` now requires `ValueFrom`, and its create and update write the value.
  - `Redacted` from `@notation/core` holds a secret value. Turning it into a string or JSON throws, and `console.log` prints `Redacted(<hidden>)`. A source implements the `Source` interface from `@notation/std/sources`, and a resource reads a value with `getValue(id)`.
  - The reconciler removes every secret value that the process read from the errors of operations before it records them, and the CLI removes them from the error that it prints when a command fails.

### Patch Changes

- 5f2bde9: A rate-limited Cloudflare request now throws a pending error marked as throttled, so a create lookup that is rate-limited runs again later instead of counting as finding the resource.
- Updated dependencies [aa8eea2]
- Updated dependencies [a9e3fe4]
  - @notation/resource@0.20.0
  - @notation/core@0.20.0
  - @notation/std@0.20.0
  - @notation/utils@0.20.0

## 0.19.0

### Minor Changes

- e41a52e: Deploy now generates the name of a Cloudflare Worker, as it does for AWS names (RFC 0018).

  - **Breaking:** `$worker` no longer takes a `name` option. Code that passes it no longer type-checks.
  - A Worker that deploy creates is named `<app>--<stage>--<id>-<instance>`, with 8 random hex characters as the instance, such as `shop--prod--orders-3f9a1c2e`. Before, it was named `<app>--<stage>--<id>`, or `<app>--<stage>--<name>`. A name that is too long is cut before the instance.
  - The longest name is 54 characters, not 63. A Worker's name is the first label of its workers.dev URL, and a preview URL puts an 8 character version prefix and a hyphen in the same label.
  - Plan shows the name of a Worker that deploy creates as unknown, and so its workers.dev URL, a Durable Object binding to a namespace that it hosts, and a service binding to it.
  - `WorkerScript`'s `ScriptName` has a `physicalName` rule, so config can't set it. A Durable Object binding to a namespace on another Worker, and `BoundDurableObjects[].scriptName`, read the host's name through an output ref. A Worker that binds itself as a service refers to its own name, and is created once with the binding. The binding is now a contribution, as for a service binding to another Worker, so it comes after the bindings in config. A Worker that binds itself is updated once on the next deploy when this changes the order of its bindings.
  - `DurableObjectTransferSources` now holds one entry for each hosted namespace and each other Worker that binds it: the namespace id, the Worker's `$worker` id, its name from its state record, and the start of the name that deploy generates for it. The host reads the names of those Workers from state, with no dependency on them. The param is hidden and not compared, so the change of shape does not update a Worker.
  - When a namespace is new to a Worker, and a Worker that binds it has no state record, deploy fails if a Worker in the account with a name that deploy gives that Worker hosts the namespace's class. Such a Worker may be the old host, with its record lost. Without the check, the new host would start an empty namespace while the old Worker keeps the objects. The check matches a generated name, cut as deploy cuts it. It can fail a deploy that is correct, for a Worker whose id ends in something that looks like an instance.
  - `$worker` no longer checks that no two Workers get the same name.
  - **Breaking:** `WorkerGroupConfig` in `@notation/cloudflare/workers` no longer has `scriptName` or `transferSources`.

### Patch Changes

- 19036ae: Deploy needs one new IAM permission, `logs:DescribeLogGroups`, for the log group's read. An authorizer is now looked up with `GetAuthorizers`, which needs `apigateway:GET` on the API's authorizers. A deploy that changes a log group's `kmsKeyId` or `tags` also needs `logs:AssociateKmsKey` or `logs:DisassociateKmsKey`, and `logs:ListTagsForResource`, `logs:TagResource` and `logs:UntagResource`.

  A deploy now takes over a resource that already exists, instead of failing. This recovers a resource that an earlier deploy created but did not record.

  - When a resource's `create` reports that the resource already exists, deploy takes the resource over, for every resource class. It reads the resource, records it with the params that the read returned, and then updates, replaces or keeps it. Every AWS name that Notation makes starts with `<app>--<stage>--`, so a resource with the same key belongs to the same deployment. Deploy does not check who made the resource. Deploy output prints `Took over <id>: it already existed, so deploy read it and now compares it with config` for each takeover.
  - `@notation/resource` adds `ResourceAlreadyExistsError`. A `create` handler throws it when the provider refuses the create because the resource already exists. A provider package should start each resource's name with the app and the stage, with `physicalName` on the name's schema item or with `scopedPhysicalName`, because deploy takes over any resource with the same key.
  - Deploy writes a state record with `lastOperation: "creating"` before it calls a resource's `create`, and replaces it when the create is done. Plan and deploy decide **create** for a resource with a `creating` record, and its dependents plan against unknown outputs. `notation plan` prints `recovers a create that an earlier deploy did not finish` under such a create.
  - `find` now takes only `params`, and `create` no longer receives a token. `find` returns the key of the one resource that a create with those params makes, throws `ResourceNotFoundError` when there is none, and must fail when several match. Deploy calls `find` before every `create` of a class that has `find`, and takes over what it finds. A resource whose key the provider assigns, such as an API Gateway API, is then not made a second time.
  - When the lookup of a create with an unknown outcome finds the resource, deploy takes it over too, and puts what is missing, such as a log group's retention, in the same deploy.
  - After a takeover, deploy updates each param that the resource's `read` does not return, because it cannot tell whether the param matches config. A param whose difference would replace the resource is assumed to match.
  - The create of a replacement does not take over a resource that has the key of the resource it replaces. A replacement with a generated name has a new name, so this applies to a resource whose key stays the same, such as a Cloudflare Worker. This holds when `find` returns the resource before the create, when the provider reports that the resource exists, and when the lookup of a create with an unknown outcome finds it. Deploy fails, and writes the record of the replaced resource back, so the next deploy replaces it again. The rule does not cover a dependent that the replace deleted because it blocks the delete, which deploy creates again later in the same deploy.
  - Deploy fails the create instead of taking a resource over when the provider assigns the resource's key and its class has no `find`, when `find` finds no resource or several, or when the class has no `read`.
  - When create fails and its outcome is not classified as unknown, deploy writes back the record that it started from, or removes the `creating` record when it started from none. This includes a create that the provider refused because the resource exists, when deploy cannot take the resource over. The create of a replacement then writes back the record of the replaced resource.
  - The orphan sweep and destroy delete the resource of a `creating` record by the key that `find` returns or that the record holds. When `find` finds no resource, or no key is known, they remove only the record, and emit a `skip` event with the reason `not-created` or `key-unknown`.
  - When the `creating` record names another key than config, the resource that the unfinished create may have made under the old key is left in the provider. A class with a key that the provider assigns and no `find`, such as API Gateway's `LambdaIntegration`, is created a second time when a create stops before deploy records it.
  - `awsCreate` in `@notation/aws/resources` takes an `alreadyExists` option. API Gateway's `RouteAuth` and `LambdaIntegration` now wrap their `create` in `awsCreate`, so a `CreateAuthorizer` or `CreateIntegration` call that times out or gets a server error has an unknown outcome, and the `creating` record stays. `LambdaIamRole`, `LambdaFunction`, `LambdaPermission`, `LambdaLogGroup`, `LambdaEventSourceMapping`, `eventBridge.EventBus`, `eventBridge.Rule`, `sqs.Queue`, and API Gateway's `Stage` and `Route` report an existing resource as `ResourceAlreadyExistsError`, as does Cloudflare's `WorkerScript`. A Worker with the same name that already exists in the account is now taken over.
  - API Gateway's `Api` and `RouteAuth` are found by name, `Route` by its route key, `sqs.Queue` by its name, and `LambdaEventSourceMapping` by its function and event source. `LambdaEventSourceMapping`'s `find` leaves out a mapping that is being deleted. `Api`, `LambdaFunction`, `LambdaEventSourceMapping` and `sqs.Queue` are no longer tagged with `notation:create-token` when they are created. A resource that an earlier version created keeps the tag, and deploy does not remove it. The read of an `Api` leaves the tag out of `Tags`, so the tag does not replace the API. `LambdaEventSourceMapping` supports one mapping per function and event source.
  - `LambdaLogGroup` gains a `read`, so deploy takes over a log group with the function's log group name. This covers the log group that Lambda makes when a function first logs, and one that a deleted function left. Its update now sets each changed param with its own API call. Before, a change to `kmsKeyId` or `tags` was sent to `PutRetentionPolicy`.
  - `LambdaLogGroup` reports a failure to set its retention policy, after the log group was made, as `ResourceCreationUnknownError`. The EventBridge rule and `sqs.Queue` check that no resource with the name exists before they create it. When the rule's targets can't be put during create, it deletes the rule, and reports a failed delete as `ResourceCreationUnknownError`. `LambdaRolePolicyAttachment` treats a detached policy as deleted.

  Deploy now generates the AWS names of functions, roles, queues, rules, schedules, event buses and APIs, and config cannot set them.

  - **Breaking:** `lambda()`, `$lambda`, `queue()`, `api()`, `eventBus()`, `rule()`, `schedule()` and `eventBridge.bind(bus).defineRule()` no longer take a `name` option. A resource class carries all of the provider's fields, including the name field, but the reconciler generates the name from the resource ID. There is no override for now. If an exact name is needed later, an override will be added then. `jwtAuthorizer()` keeps its `name`, which is unique only within its API, and a Cloudflare Worker keeps its name.
  - A declaration gets a generated name: `<app>--<stage>--<base>-<instance>`. The base is the resource's state key without its type prefix, in lower case, with each run of characters other than `a-z` and `0-9` turned into one `-`. The instance is 8 random hex characters. For example, `$lambda({ id: "todos" })` is named `my-app--prod--todos-1a2b3c4d`, and its role `my-app--prod--todos-role-5e6f7a8b`. Before, they were named `my-app--prod--todos` and `my-app--prod--todos-role`.
  - Deploy generates Lambda's `FunctionName`, the Lambda role's `RoleName`, SQS's `QueueName`, the `Name` of an EventBridge rule, schedule and event bus, and the `Name` of an API Gateway API. A FIFO queue's generated name ends in `.fifo`. A Cloudflare Worker's name does not change.
  - Deploy generates the name when it first creates the resource, and keeps it in state. Later deploys read the name from state. Deploy writes the name in the `creating` record before it calls the provider, so a deploy that stops during the create finds the resource again under the same name.
  - **A resource that is already in state keeps its name.** An upgrade renames nothing. A resource gets a generated name when deploy next replaces it.
  - A replace still deletes the resource first. The replacement of a resource with a generated name gets a new name. So the replacement of such a queue does not wait for SQS to release the old name.
  - A resource that an earlier version named from its `name` keeps that name when you remove `name`, until deploy next replaces it.
  - `notation plan --json` shows a generated name as `{ "$unknown": "after-apply" }` until the resource exists, and for a resource that deploy replaces. A param that takes the name, such as a role policy's `RoleName` or a rule's `EventBusName`, is unknown until then too. The plan of a replace does not list the name among the changed fields.
  - The infra code can't read a generated name. Read it through an output ref, such as `ordersBus.name`.
  - The constructs no longer check that no two declarations get the same AWS name, because a generated name has its own instance. Two Lambda functions whose ids differ only in case, such as `myFn` and `myfn`, are allowed.
  - A generated name that is too long is cut before the instance. With a long app name and a long stage name, the cut removes the whole id, and such names differ only in the instance.
  - `@notation/resource`: a param's schema item takes `physicalName: PhysicalNameRule`, which has `maxLength` and two new fields. `ending` is a function that takes the resource's params and returns the ending of a generated name, such as `.fifo`. `ending` replaces `requiredEnding`, which is removed, and `physicalName` and `scopedPhysicalName` no longer keep an ending when they shorten a name. `base` is a function that maps the resource ID to the base of a generated name, and without it the base is the whole resource ID. The config type leaves out a param with `physicalName`, and plan and deploy throw when `deriveParams` or untyped config supplies it. Deploy always generates it. `generatedPhysicalName` makes the name. A dependent reads the name through an output ref, because config does not hold it. `scopedPhysicalName` stays the tool for a fixed name on a class without `physicalName`, such as a Cloudflare Worker's.
  - **Breaking:** `deploy` in `@notation/reconciler/durable` takes a required `nameScope: { app, stage }`. `deployApp` in `@notation/core` passes the deployment's app and stage.

  Generated names have these limits:

  - A generated name is only in state. If the state record of a resource with a generated name is lost, other than by a deploy that stopped during the create, the next deploy creates a second resource with a new name, and the first stays in AWS.
  - If the create of a queue ends with an unknown outcome and you then turn `fifo` on, state keeps a name without `.fifo`, and deploy fails until you turn `fifo` off again.

- e41a52e: Cloudflare sometimes reports a Worker as not found for about a second after the upload that created it, which failed the deploy. `WorkerScript`'s create now reads the Worker after the upload, and reads it again every 250 ms until Cloudflare finds it. If Cloudflare still reports the Worker as not found 15 seconds after the upload, the create fails.
- Updated dependencies [3628aa5]
- Updated dependencies [19036ae]
- Updated dependencies [e41a52e]
  - @notation/resource@0.19.0
  - @notation/core@0.19.0
  - @notation/std@0.19.0

## 0.18.0

### Minor Changes

- 968e03d: A Durable Object namespace is deleted only when it is unprotected in state. Plan and deploy fail, before deploy changes anything, for a change that would delete a protected namespace.

  - `$durableObject({ id, class, protect })` takes `protect`, which defaults to `true`. Plan reads it from the state of the hosting Worker. To delete a namespace, deploy `protect: false` first, which updates the Worker. A later deploy can remove the declaration, remove the Worker, or change the Worker's `id` or `name`.
  - Plan fails when a Worker no longer hosts a protected namespace that it hosted. This covers a removed declaration, and a changed `id`, with or without a changed `class`. Before, deploy deleted the namespace.
  - Deploy moves a namespace, with its objects, when its class export moves to another Worker and the old host still binds the namespace. The new host's upload moves it, using Cloudflare's `expecting-transfer` and `transferred` exports entries. Plan fails when the old host no longer binds a protected namespace whose class moved, when the move also changes the class, and when the new host gets a namespace that another Worker binds in the deploy that renames or deletes another of its namespaces. Deploy fails before any upload when the new host is created in the same deploy, which plan doesn't catch, and when the old host hosts a namespace that Cloudflare doesn't list as SQLite. Before, deploy deleted the namespace on the old host, and the new host got a new, empty namespace.
  - Plan fails when a Worker that hosts protected namespaces is removed or replaced, as when its `id` or `name` changes. Before, deploy deleted the Worker with its namespaces.
  - The check that a namespace doesn't take another namespace's class runs at plan, not during the Worker's upload.
  - `defineOperations` takes `rejectChange(previous, desired, { replace })`. It returns a message to fail plan and deploy with. The resource class and its instances expose it. Plan and deploy call it for each resource that has a state record, and for each orphan that the orphan sweep deletes, with `desired` undefined. `replace` is true when deploy deletes the resource and creates it again, also when a replaced dependency's delete needs it deleted first. `notation destroy` doesn't call it.
  - Deploy now fails with a param's `rejectReplace` message before it changes any resource, when the param's value is known before deploy. Before, deploy failed just before the resource's operation.

### Patch Changes

- Updated dependencies [968e03d]
  - @notation/resource@0.18.0
  - @notation/core@0.18.0
  - @notation/std@0.18.0

## 0.17.0

### Minor Changes

- f490162: New package. `@notation/cloudflare/workers` declares Cloudflare Workers and Durable Object namespaces, in runtime modules, as RFC 0015 describes.

  - `$worker({ id, bindings, compatibilityDate, compatibilityFlags, url })` declares the Worker that its module deploys as. The module has a default export. `bindings` binds a namespace from `$durableObject` as a Durable Object namespace, another Worker as a service binding, and a string as plain text. `WorkerEnv<typeof worker>` and `WorkerHandler<typeof worker>` type `env` and the default export. The Worker is named `<app>--<stage>--<id>`, and is served on workers.dev unless `url` is `false`. `compatibilityDate` is required. `nodejs_compat` is always added to the compatibility flags.
  - `$durableObject({ id, class })` declares a namespace. The Worker that binds the namespace and exports its class hosts it. Other Workers that bind it bind it on that Worker, and are uploaded after it. Plan fails, naming the Worker's module, when no Worker that binds the namespace exports the class, or when two do.
  - The user exports the class from the Worker's module, under its own name. Deploy doesn't add the export.
  - A new namespace uses SQLite storage. Deploy uploads Cloudflare's declarative `exports` map. A namespace whose class changes, with the same `id`, is renamed and keeps its objects. A namespace whose declaration is removed is deleted, with its objects.
  - `@notation/cloudflare/resources` exports the resources `cloudflare/workers/WorkerScript`, which uploads a Worker with its bindings and namespaces, and `cloudflare/workers/WorkerSubdomain`, which serves it on workers.dev. They read `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The account is stored in state. Plan and deploy fail when `CLOUDFLARE_ACCOUNT_ID` differs from the account in state.

- 614ce3f: Deploy resources that depend on each other through contributions, as RFC 0011 describes. Before, plan and deploy failed on any dependency cycle.

  - In each loop, deploy picks a placeholder: a member that depends on the others only through its contributions, whose params that those contributions set are optional and don't force a replacement, and whose type has `update`. Deploy creates it without the contributions that refer to the other members, creates the other members, and then updates it with its full params. With drift detection, a placeholder that no longer exists is created again in the first pass. A dry run stops after the first pass, and then reports the decision for each placeholder that has a record.
  - Deploy then applies every member again until no output changes, for at most one pass per member, and at least two. If an output still changes, deploy fails with `ResourceCycleError`, naming the outputs that changed. When no member of a loop can be the placeholder, plan and deploy fail with `ResourceCycleError`, which says why for each member.
  - Deploy replaces a member of a cycle as it replaces any resource, and destroy deletes the members of a cycle in the reverse of their order in deploy. In both, a member is deleted while another member still refers to it, and the orphan sweep does the same for orphans that refer to each other. Each replace of a member adds a pass. A replaced member is created without its contributions that refer to itself, or to a member that the replacement deleted because it blocks the delete, and a later pass updates it. A placeholder's record leaves out the edges to the members it was created without.
  - A type can set `deleteTakesDependents`. Its `delete` then gets a fourth argument, `{ dependents }`: the resources whose state records depend on the deleted resource, which deploy updates or deletes in the same run. A provider that refuses to delete a resource that others refer to can force the delete when every reference comes from a dependent. Exports `ResourceDeletion` from `@notation/resource`.
  - The removal of the record of a dependent that blocks the delete of a replaced resource has the state write key `state:delete:<id>:replace:<replaced id>`, so that two replacements in one deploy can each delete the same dependent.
  - Plan nodes have `cycle` and `placeholder`. Plan plans a member that comes before a replaced member again, so that it shows the update that deploy makes, and `notation plan` prints a line for a placeholder. Plan nodes have `brokenDependents` for a replaced resource whose type sets `deleteTakesDependents`: the declared resources whose records depend on it and that deploy does not delete first. `notation plan` prints them, as their references to the resource are broken from the delete until deploy updates them.
  - Resources have `getFixedDependencies()` and `getContributedParams({ from })`, and `getParams({ excludeContributionsFrom })` returns the params without the contributions that depend on the given resources. Exports `changedKeys` and `forcesReplacement` from `@notation/resource`.
  - `@notation/cloudflare`: a Worker's service binding to another Worker is a contribution to its script's `Bindings`, which is now a collected param. Two Workers can bind each other as services. Cloudflare refuses to delete a Worker that another Worker binds as a service, or whose Durable Object namespace another Worker binds. `WorkerScript` now forces that delete when every Worker that refers to it is a dependent in the deployment, and fails with an error that names the other Workers when one is not. So a Worker that other Workers of the app bind can be renamed, and two Workers that bind each other can be destroyed or removed from code. Workers that each bind a namespace that the other hosts still fail plan. The service bindings now come after the bindings in config, so a Worker whose service bindings came before other bindings is updated once on the next deploy.

### Patch Changes

- 57460fa: - A `WorkerScript` read or delete treats the Worker as not found only when Cloudflare returns error code 10007. Any other 404 fails with the API error, so a delete no longer drops a Worker from state while it still runs.
  - A `WorkerSubdomain` read on an account with no workers.dev subdomain (code 10007) fails with a message that says how to set one up. Any other 404 still fails with the API error.
- Updated dependencies [ae3d823]
- Updated dependencies [614ce3f]
- Updated dependencies [ce76cd5]
- Updated dependencies [ce76cd5]
- Updated dependencies [d93d65a]
- Updated dependencies [d00b769]
- Updated dependencies [9d669fc]
- Updated dependencies [35206ce]
- Updated dependencies [8839f28]
- Updated dependencies [f490162]
- Updated dependencies [e9da750]
- Updated dependencies [e4f4157]
- Updated dependencies [f490162]
- Updated dependencies [7eb8766]
- Updated dependencies [1cce9df]
- Updated dependencies [ce76cd5]
- Updated dependencies [3fefade]
- Updated dependencies [ce76cd5]
- Updated dependencies [121442b]
- Updated dependencies [4776f9f]
- Updated dependencies [6cec012]
- Updated dependencies [f490162]
  - @notation/core@0.17.0
  - @notation/resource@0.17.0
  - @notation/std@0.17.0
