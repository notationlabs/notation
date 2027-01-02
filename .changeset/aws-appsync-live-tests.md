---
"@notation/aws": minor
---

Mark the main AWS AppSync resources as tested, because their live tests now pass: `AppSyncGraphqlApi`, `AppSyncGraphqlSchema`, `AppSyncDataSource`, `AppSyncFunction`, `AppSyncResolver`, `AppSyncApi`, `AppSyncChannelNamespace` and `AppSyncAccessKey`. The AppSync page says what the tests cover. None has a Blood version.

The tests found these problems, which are fixed:

- An `AppSyncDataSource` couldn't be used with an Event API, because it required `MetricsConfig`, which Event APIs refuse. `MetricsConfig` and `Description` are now optional, and so is the `MetricsConfig` of an `AppSyncResolver`.
- Each deploy updated an API with an OpenID Connect provider, a Lambda authorizer or a `LogConfig`, and a data source with a `DynamodbConfig`, if the config left out a member that AppSync fills in.
- Deploy refused to remove most optional settings, so you couldn't move an API from one way to sign in to another, or a function from mapping templates to code. It now removes them. Deploy can also remove the `Description` of an `AppSyncAccessKey`.
- Deploy couldn't repair a function or resolver that someone had moved between mapping templates and code, or between a unit and a pipeline resolver.

Deploy still refuses to replace these resources, because that would cut off clients. You can now override that with `--override-loss-protection`. Only an `AppSyncGraphqlSchema` can move to another API, because the old API keeps its schema.
