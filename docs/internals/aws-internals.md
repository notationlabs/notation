# AWS Internals

`@notation/aws` compiles high-level service declarations (`$lambda`, `api()`, `queue()`, `rule()`, `schedule()`) into resource primitives under `@notation/aws/resources`. It also strips infra expressions from runtime bundles and handles AWS SDK eventual consistency and partial failures.

## Resource groups

All AWS constructs extend `AwsResourceGroup` (`packages/aws/src/resource-group.ts`), which subclasses `ResourceGroup` with `platform = "aws"`:

```ts [packages/aws/src/resource-group.ts]
export class AwsResourceGroup<
  C extends Record<string, any> = Record<string, any>,
> extends ResourceGroup<C> {
  platform = "aws";
}
```

High-level groups validate IDs and cross-resource invariants during module evaluation or inside `whenLoaded` callbacks. This runs before the planner builds the resource graph (see [Resource Graph](./resource-graph.md)).

## Client initialisation

SDK v3 clients are constructed lazily on first use rather than at import time. Offline commands (`notation compile`, `notation viz`) therefore never load AWS config files or fail when credentials are absent.

### Region enforcement

`region()` (`packages/aws/src/resources/config.ts`) reads `process.env.AWS_REGION` with no default fallback and throws immediately if unset.

### Lazy client cache

`lazy(create)` (`packages/aws/src/resources/utils/checked-client.ts`) memoises the clients. `packages/aws/src/resources/utils/aws-clients.ts` has eleven singleton client factories: `stsClient`, `cloudWatchLogsClient`, `dynamoDbClient`, `lambdaClient`, `apiGatewayV2Client`, `iamClient`, `eventBridgeClient`, `eventBridgeSchedulerClient`, `s3Client`, `snsClient`, and `sqsClient`. `cloudWatchLogsClient`, `dynamoDbClient`, `lambdaClient`, `apiGatewayV2Client`, `iamClient`, `eventBridgeClient`, `eventBridgeSchedulerClient`, `s3Client`, `snsClient` and `sqsClient` return the Blueprints clients of `@notation/blueprints-aws-cloudwatch-logs`, `@notation/blueprints-aws-dynamodb`, `@notation/blueprints-aws-lambda`, `@notation/blueprints-aws-apigatewayv2`, `@notation/blueprints-aws-iam`, `@notation/blueprints-aws-eventbridge`, `@notation/blueprints-aws-scheduler`, `@notation/blueprints-aws-s3`, `@notation/blueprints-aws-sns` and `@notation/blueprints-aws-sqs`. `stsClient` returns an AWS SDK client.

`getAwsAccountId()` (`packages/aws/src/resources/context.ts`) caches the `STSClient` `GetCallerIdentityCommand` promise for the process. It clears the cached promise on failure so transient errors can retry. The Blood CLI checks the login itself. It sends the account to the Node process that runs the classes of the app, and `expectAwsAccount()` then refuses the credentials of any other account.

### Blueprints clients

`LambdaLogGroup` calls the methods of the `CloudWatchLogs` client with plain objects, such as `cloudWatchLogsClient().createLogGroup({ logGroupName })`. `LambdaFunction`, `LambdaFunctionConcurrency`, `LambdaPermission` and `LambdaEventSourceMapping` call the methods of the `Lambda` client in the same way, such as `lambdaClient().addPermission(params)`, and the API Gateway resources call the `APIGatewayV2` client. The client sends each call with the AWS SDK. When a call fails, the client throws an `AwsError`, or its subclass for the kind of the blueprint error that AWS's answer matched, such as `AwsNotFoundError`. It throws an `AwsNetworkError` when no answer arrived, and an `AwsCancelledError` when the caller's signal stopped the call. The error that the SDK threw is the `cause`.

The message of each error is AWS's message. The error's `metadata` holds the details of the call: `provider`, `service`, `call`, `command`, `status` and `code`, without `status` and `code` when no answer arrived. When an operation fails, the reconciler reads the details with `errorMetadata` from `@notation/blueprints-core` and prints them below the message:

```
✗ aws:lambda:orders:log-group  delete failed, 3.2s
  AWS: connect ETIMEDOUT
  Request: DeleteLogGroupCommand
```

Each of these resources handles its errors in its own `try`/`catch`. A `catch` first handles the errors that the resource treats in its own way, by matching the error against the blueprint errors of the call, such as `matchError(error, logs.deleteLogGroup)?.kind === "not found"` for a log group that is already gone. The `catch` then throws what one of the mappers of `packages/aws/src/resources/utils/errors.ts` returns. The mappers delegate to `@notation/resource`, and each returns the error to throw:

- `mapToStandardError` returns `ResourceOperationPendingError` for a `retry` error, such as `ThrottlingException`, so deploy tries the operation again after the SDK's own retries. The mapper also retries an API Gateway 409 `ConflictException` with the specific concurrent modification message. Other conflicts keep their original classification.
- `mapToStandardCreateError`, for `CreateLogGroup`, returns `ResourceCreationUnknownError` when the create may have made the log group, as `awsCallMayHaveTakenEffect` decides below, and `ResourceAlreadyExistsError` for an `already exists` error. Otherwise it returns what `mapToStandardError` returns.
- `mapToCreatedError`, for `PutRetentionPolicy` after `CreateLogGroup`, returns `ResourceCreationUnknownError`, so deploy reads the log group and updates it to match the config.

### Optional services

`packages/aws/package.json` decides whether a service is included. The blueprint package of an included service is in `dependencies`, and that of an optional service is an optional peer in `peerDependencies`. Package managers don't warn about an optional peer that is missing.

The two kinds differ in these places:

|                             | Included, such as SNS     | Optional, such as CodeDeploy         |
| :-------------------------- | :------------------------ | :----------------------------------- |
| Import path and `provider`  | `@notation/aws/resources` | `@notation/aws/resources/codedeploy` |
| Client                      | `utils/aws-clients.ts`    | `codedeploy/client.ts`               |
| Loads the blueprint package | With a static import      | With `optionalPackage()`             |

`optionalPackage()` (`packages/aws/src/resources/utils/optional-package.ts`) imports the package dynamically at the top level of the module. Node.js resolves static imports before it runs any code, so only a dynamic import can fail with a message that says what to install.

A state record has the `provider` of its class. After the resource has left the code, deploy imports the class from that path to delete it. **The path must therefore stay the same.** If an optional service becomes an included one, its old path still has to export classes with the old `provider`.

The login of an optional service is the login of `@notation/aws/resources`. Deploy recognises every class of these paths as an AWS resource, so it also checks the account and the region of the stage for them (see `isAwsResource` in `packages/reconciler/src/aws-target.ts`).

### Error classification

`awsCallMayHaveTakenEffect` (`packages/aws/src/resources/utils/errors.ts`) returns true when a call may have taken effect without a response reaching the caller. It reads the errors of the Blueprints clients and of the AWS SDK clients:

- **Blueprints client errors** – an error whose `metadata`, which `errorMetadata` from `@notation/blueprints-core` reads, has a `status` of `500` or more, or has no `status` because no answer arrived, as for `AwsNetworkError` and `AwsCancelledError`. A missing region or missing credentials is thrown without `metadata`, and doesn't count. The client wraps every other SDK error that has no answer as `AwsNetworkError`, including one that the SDK throws before it sends the request, such as a serialisation or endpoint error. Such an error counts, even though the call made no change, because it can't be told apart from a request whose answer was lost.
- **AWS SDK errors** – HTTP `5xx` statuses (`$metadata.httpStatusCode >= 500`), `TimeoutError`, or network error codes (`ECONNABORTED`, `ECONNRESET`, `EPIPE`, `ETIMEDOUT`).

`awsCreate` wraps the `create` handlers of the resources that call AWS SDK clients:

- **Existing resource** – Errors matching an `alreadyExists` predicate become `ResourceAlreadyExistsError`.
- **Uncertain creation** – Errors for which `awsCallMayHaveTakenEffect` returns true become `ResourceCreationUnknownError`. [Recovery](./recovery.md) then triggers `find` or `read` before retrying.

### Calls after a create

Some resources need more calls after the one that creates them, such as `StartLogging` for a trail. If `create` throws for one of these, deploy doesn't record the resource, and the next deploy refuses it as one that someone else made. `finishCreate` (`packages/aws/src/resources/utils/finish-create.ts`) therefore makes the calls like this:

1. An error that can go away repeats the create, up to eight times. The callback context has the key in `created`, so the resource isn't created twice.
2. Any other error is kept in memory, and `create` returns the key. Deploy then records the resource.
3. The read after the create calls `checkCreated`, which throws the kept error once.
4. The next deploy reads the resource, finds what differs from config, and updates it.

`read` must show each setting that these calls make, because step 4 depends on it. For example, `AWSConfigDeliveryChannel` reads whether the recorder runs.

CloudTrail's error for a missing trail has two documented statuses, 404 and 400, but the blueprint matches 404 only. `packages/aws/src/resources/cloudtrail/shared.ts` therefore knows that error, and the ones for a conflict and for throttling, by their code alone. AWS documents two statuses for most errors of Organizations and IAM Identity Center too, so their hand-written resources make each call through `callsByCode` (`packages/aws/src/resources/utils/calls-by-code.ts`).

## Compiler stubs

During runtime bundling, `@notation/build` inspects `@declaration` and `@resource` JSDoc marks (see [Transforms](./transforms.md)). It strips infra-only imports and replaces resource references with minimal runtime stubs.

### Lambda declaration stripping

`$lambda` (`packages/aws/src/lambda/lambda-declaration.ts`) carries `@declaration shared: id, event, env; keys: env; entry: handler`:

| Option  | Transform                                                              |
| :------ | :--------------------------------------------------------------------- |
| `id`    | Kept verbatim                                                          |
| `event` | Kept with bound infra resources replaced by `@resource runtime:` stubs |
| `env`   | Retains only the returned object keys mapped to `undefined`            |

Bound infra resources passed to `sqs.bind()`, `apiGateway.bind()`, or `eventBridge.bind()` inside `event` are replaced by their `@resource runtime:` stubs. `createRuntimeEnv` (`packages/aws/src/lambda/declaration.ts`) reads the retained `env` keys from `process.env` at invocation time.

Under the `"notation-runtime"` export condition, `@notation/aws/lambda` resolves to `packages/aws/src/lambda/runtime.ts`. There, `$lambda` attaches `createRuntimeEnv` and `createDecode`, while infra-only exports (`lambda()`, `LambdaGroup`, `eventSourceMapping()`) throw.

### Service stub shapes

When runtime code references an infra construct inside a kept option, the compiler replaces the call result according to its `@resource` mark:

| Construct           | Stub         |
| :------------------ | :----------- |
| `api()`             | `{}`         |
| `eventBus()`        | `{}`         |
| `defaultEventBus()` | `{}`         |
| `queue()`           | `{ schema }` |
| `jwtAuthorizer()`   | `{ claims }` |

`api()`, `eventBus()`, and `defaultEventBus()` carry `@resource runtime:`. `queue()` carries `@resource runtime: schema`, and `jwtAuthorizer()` carries `@resource runtime: claims` and falls back to `{}` when `claims` is omitted.

Bare `@resource` constructs (`lambda()`, `eventSourceMapping()`, `router()`, `route()`, `rule()`, `schedule()`) have no runtime stub and fail the build if referenced by a runtime handler.

## Naming rules

### Resource ID helpers

`resourceId(type, ...ids)` (`packages/aws/src/id.ts`) joins parts with `:`. Because declared IDs cannot contain `:`, distinct declarations never collide. Variable segments that may contain `:` (such as a route key) are placed last.

`nameBase(resourceId)` strips the leading `<type>:` prefix when deriving AWS physical names (see [Physical Names](./physical-names.md)).

### Name claim registry

`claimAwsName(kinds, name, declaration)` (`packages/aws/src/naming.ts`) stores claimed AWS names in a `perCollection("@notation/aws/awsNameClaims", ...)` map keyed by `` `${kinds}\n${name}` ``.

`JwtAuthorizerGroup` calls `claimAwsName` to reject duplicate authorizer names within the same API (`JWT authorizers of the API "<apiId>"`). When `name` is omitted, it defaults to `id`.

Separately, `assertUniqueLambdaId` checks active `ResourceGroup` instances for duplicate `LambdaGroup` IDs via `Symbol.for("@notation/aws/LambdaGroup")`.

## Child resource IDs

Each high-level construct populates deterministic child resource IDs in state (`resourceId(...)`).

### Lambda child resources

`LambdaGroup` (`packages/aws/src/lambda/lambda.ts`) registers these child resources for a function with ID `<id>`:

| Child ID                      | Resource                               |
| :---------------------------- | :------------------------------------- |
| `aws:lambda:<id>`             | `aws.lambda.LambdaFunction`            |
| `aws:lambda:<id>:role`        | `aws.lambda.LambdaIamRole`             |
| `aws:lambda:<id>:role-policy` | `aws.lambda.LambdaRolePolicy`          |
| `aws:lambda:<id>:log-group`   | `aws.lambda.LambdaLogGroup`            |
| `std:lambda:<id>:zip`         | `std.fs.Zip` or `std.fs.File`          |
| `aws:lambda:<id>:concurrency` | `aws.lambda.LambdaFunctionConcurrency` |

`aws:lambda:<id>:log-group` defaults to `retentionInDays: 30`. Its `logGroupName` is a `physicalName` param with the prefix `/aws/lambda/`, so deploy generates the name before the function exists, and a recorded name is kept. `aws:lambda:<id>:role-policy` always holds a statement that grants `logs:CreateLogStream` and `logs:PutLogEvents` on the log group, and other code adds statements with `group.policy.contribute()`.

The function depends on the log group through `LoggingConfig.LogGroup`, and on the policy through `dependOn`. Each line lists a resource and the resources it depends on:

```
aws:lambda:<id>:role-policy -> aws:lambda:<id>:role, aws:lambda:<id>:log-group
aws:lambda:<id>             -> aws:lambda:<id>:role, std:lambda:<id>:zip, aws:lambda:<id>:log-group, aws:lambda:<id>:role-policy
```

So deploy creates the log group and the policy before the function, and destroy deletes the function first. An execution environment that starts before the function can write to its log group drops its logs for as long as it runs. The role doesn't grant `logs:CreateLogGroup`, because with it, a function's logs that are delivered after destroy can create the log group again. `std:lambda:<id>:zip` uses `std.fs.Zip` for `code.type === "file"`, `std.fs.File` for `code.type === "zip"`, and is omitted for `BundleLike` inputs. `aws:lambda:<id>:concurrency` is registered only when `concurrency` is set.

### API Gateway child resources

API Gateway constructs (`packages/aws/src/api-gateway/`) register these child resources:

| Child ID                                 | Resource                           |
| :--------------------------------------- | :--------------------------------- |
| `aws:api:<apiId>`                        | `aws.apiGateway.Api`               |
| `aws:api:<apiId>:stage`                  | `aws.apiGateway.Stage`             |
| `aws:api-authorizer:<apiId>:<authId>`    | `aws.apiGateway.RouteAuth`         |
| `aws:api-route:<apiId>:<METHOD> <path>`  | `aws.apiGateway.Route`             |
| `aws:api-integration:<apiId>:<lambdaId>` | `aws.apiGateway.LambdaIntegration` |
| `aws:api-permission:<apiId>:<lambdaId>`  | `aws.lambda.LambdaPermission`      |

`aws:api:<apiId>` uses `ProtocolType: "HTTP"`, and `aws:api:<apiId>:stage` configures `StageName: "$default"` with `AutoDeploy: true`. `aws:api-integration:<apiId>:<lambdaId>` and `aws:api-permission:<apiId>:<lambdaId>` are added on `lambdaGroup` via `addOnce`.

### SQS child resources

`QueueGroup` (`packages/aws/src/sqs/queue.ts`) registers these child resources:

- **`aws:sqs-queue:<queueId>`** – `aws.sqs.Queue`
- **`aws:sqs-mapping:<queueId>:<lambdaId>`** – `aws.lambda.LambdaEventSourceMapping` (added to the `QueueGroup` by `"~subscribe"`, depending on `lambdaGroup.policy`)

### EventBridge child resources

EventBridge constructs (`packages/aws/src/event-bridge/`) register these child resources:

| Child ID                                      | Resource                          |
| :-------------------------------------------- | :-------------------------------- |
| `aws:eventbridge-bus:<busId>`                 | `aws.eventBridge.EventBus`        |
| `eventbridge-default-bus`                     | `aws.eventBridge.DefaultEventBus` |
| `aws:eventbridge-pattern-rule:<ruleId>`       | `aws.eventBridge.EventBridgeRule` |
| `aws:eventbridge-pattern-permission:<ruleId>` | `aws.lambda.LambdaPermission`     |
| `aws:eventbridge-rule:<scheduleId>`           | `aws.eventBridge.EventBridgeRule` |
| `aws:eventbridge-permission:<scheduleId>`     | `aws.lambda.LambdaPermission`     |

`eventbridge-default-bus` sets `Name: "default"` and is deduplicated per collection. Pattern rules (`rule()` and `eventBridge.bind().defineRule()`) and schedules (`schedule()` and `eventBridge.defineSchedule()`) each add their `LambdaPermission` child onto `lambdaGroup`.

## Lambda internals

### Integration deduplication

When multiple routes on one `ApiGroup` target the same `LambdaGroup`, `RouteGroup` (`packages/aws/src/api-gateway/route.ts`) calls `lambdaGroup.addOnce(...)` for `api-integration:<apiId>:<lambdaId>` and `api-permission:<apiId>:<lambdaId>`. Each `(api, lambda)` pair therefore creates one `LambdaIntegration` and one `LambdaPermission`. The permission's `SourceArn` uses `api.outputRef("ExecuteApiSourceArn")` (`arn:aws:execute-api:<region>:<accountId>:<apiId>/*/*`).

`statementId(id)` (`packages/aws/src/resources/utils/statement-id.ts`) derives `LambdaPermission.StatementId`. IDs matching `/^[0-9A-Za-z_-]{1,100}$/` pass through unchanged. Otherwise, characters outside `[0-9A-Za-z_-]` become `_`, and the string is truncated and suffixed with `-` plus a 12-character SHA-256 hex digest of the full ID.

### Empty policies

IAM rejects an inline role policy with an empty `Statement` array as malformed. The policy of a `LambdaGroup` always holds the statement for its logs, so it is never empty. `LambdaRolePolicy` (`packages/aws/src/resources/lambda/lambda-role-policy.ts`) rejects empty `Statement` arrays before calling `PutRolePolicyCommand`, for a policy declared on its own.

On `read`, `LambdaRolePolicy` and `LambdaIamRole` (`packages/aws/src/resources/lambda/lambda-role.ts`) URL-decode RFC 3986-encoded policy documents returned by IAM. `LambdaRolePolicy` normalises single-object `Statement` values into arrays. `LambdaIamRole` re-serialises `AssumeRolePolicyDocument` compactly to match `JSON.stringify(lambdaTrustPolicy)`. It also reads a missing `PermissionsBoundary` as `null` and a missing `Description` as `""`, the defaults of those params, so drift finds a boundary or description that was added outside notation and removes it.

IAM has no call that reads one managed policy attachment. `LambdaRolePolicyAttachment.read` (`packages/aws/src/resources/lambda/lambda-role-policy-attachment.ts`) pages through `ListAttachedRolePolicies` by `Marker` and looks for the attachment's `PolicyArn`. It throws `ResourceNotFoundError` when no page lists the policy or the role is gone, so deploy attaches the policy again. A deploy needs `iam:ListAttachedRolePolicies` on the role.

### Function deployment

- **IAM propagation** – `iamPropagationError` (`packages/aws/src/resources/utils/lambda-mutation.ts`) returns `ResourceOperationPendingError` (`retryAfterMs: 1_000`) for an `InvalidParameterValueException` that says the execution role can't be assumed or lacks a permission, which IAM may not have propagated yet. `LambdaFunction` create and update and `LambdaEventSourceMapping` create and update throw it before their mapper.
- **Active polling** – `LambdaFunction.read` (`packages/aws/src/resources/lambda/lambda.ts`) polls with `ResourceOperationPendingError` (`retryAfterMs: 1_000`) until `Configuration.State` is `Active` or `Inactive` and `LastUpdateStatus` isn't `InProgress`. An idle function becomes `Inactive`, and only `Pending` blocks an update. It fails when `State` or `LastUpdateStatus` is `Failed`, with Lambda's reason.
- **Update order** – Lambda refuses `UpdateFunctionCode` while the `UpdateFunctionConfiguration` before it is in progress. `LambdaFunction.update` then throws `ResourceOperationPendingError` with `{ ConfigurationSent: true }` as its callback context, and the next attempt sends only the code. An `Architectures` change is sent with the code, as Lambda takes it only there. Tags change with `TagResource` and `UntagResource`, and `CodeSigningConfigArn` with `PutFunctionCodeSigningConfig` and `DeleteFunctionCodeSigningConfig`.
- **VPC** – Removing `VpcConfig` from config sends `VpcConfig: { SubnetIds: [], SecurityGroupIds: [] }`, which removes the function from its VPC. A function whose VPC was removed reads `VpcConfig` with empty lists, which `read` returns as no VPC. A VPC function reads `Ipv6AllowedForDualStack` `false` when no request set it, and `read` leaves that `false` out unless config sets `Ipv6AllowedForDualStack`.
- **Archive verification** – `readCode` verifies the SHA-256 base64 digest of the zip file on disk against `CodeSha256` before uploading so a deploy detects build artefacts that changed since the plan.
- **Environment variables** – `encodeEnvironment` enforces `LAMBDA_ENVIRONMENT_MAX_BYTES = 4096`. On update, removed variables are cleared by sending `Environment: { Variables: {} }`.
- **Reserved concurrency** – `LambdaFunctionConcurrency` sets `blocksDeleteOf: [LambdaFunction.type]` so replacements delete the reservation before replacing the function.

## API Gateway internals

### Name lookup

AWS assigns `ApiId`, `AuthorizerId`, and `RouteId` and permits duplicate API names. `Api.find`, `RouteAuth.find`, and `Route.find` (`packages/aws/src/resources/api-gateway/`) page through `getApis`, `getAuthorizers`, and `getRoutes` via `findOnlyInPages` (`packages/aws/src/resources/utils/paginate.ts`). They match on `Name` or `RouteKey` and fail if multiple matches exist. Both `Route.find` and `RouteAuth.find` use `listInApi`. A missing parent API on the first page means the child is absent. A missing continuation page leaves the lookup incomplete and fails recovery.

### Conflict handling

The blueprints match `ConflictException` from `CreateRoute` and `CreateStage` as an `already exists` error, so `mapToStandardCreateError` returns `ResourceAlreadyExistsError` and deploy takes over the route or stage with the same route key or name.

### Removals in updates

The update calls of API Gateway change only the members and entries they are given, so each update removes what config no longer sets with a call or a value of its own:

| Resource            | Removal                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| :------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Api`               | `""` for `Description` and `Version`, and the value of a new API for `DisableExecuteApiEndpoint`, for the `RouteSelectionExpression` of an HTTP API, and for the `ApiKeySelectionExpression` and `DisableSchemaValidation` of a WebSocket API. `deleteCorsConfiguration` before `updateApi` when the API's current CORS configuration has a member that config leaves out                                                                              |
| `Stage`             | `deleteAccessLogSettings` when the access log settings are removed or lose a member, `deleteRouteSettings` for each route key that is removed or loses a setting, `""` for `ClientCertificateId` and for each removed stage variable, `false` for `AutoDeploy`, the value of a new stage for each other setting that `DefaultRouteSettings` loses, and `untagResource` of the stage's ARN for each removed tag key, before `tagResource` sets the rest |
| `Route`             | `""` for `ModelSelectionExpression`, `OperationName`, `RouteResponseSelectionExpression` and `Target`, `[]` for `AuthorizationScopes`, `"NONE"` for `AuthorizationType`, `false` for `ApiKeyRequired`, `""` for each removed request model, and `deleteRouteRequestParameter` for each removed request parameter                                                                                                                                       |
| `LambdaIntegration` | `""` for `CredentialsArn` and `Description`, `30000` for `TimeoutInMillis`, `""` for each removed entry of `RequestParameters` and `RequestTemplates`, and `{}` for each removed status code of `ResponseParameters`, or `""` for a mapping that a status code loses                                                                                                                                                                                   |

An update reads the resource first when it needs the current members or entries. No call removes a stage's `Description` or a throttling limit of its `DefaultRouteSettings`, so `Stage.rejectChange` fails the deploy when config removes one.

Deleting an API deletes its stages, routes, integrations and authorizers, so each of those sets `blocksDeleteOf: [Api.type]`. AWS refuses to delete an integration or an authorizer that a route uses, so `Route` also lists `LambdaIntegration.type` and `RouteAuth.type`.

### Values that API Gateway rewrites

API Gateway stores some values in another form than the one it receives. `read` returns such a value as config gives it when the two are the same, so that deploy doesn't plan an update each time:

| Resource | Stored form                                                                                              |
| :------- | :------------------------------------------------------------------------------------------------------- |
| `Api`    | The CORS headers and origins in lower case, the CORS methods in capitals, and no CORS list that is empty |
| `Stage`  | The `DestinationArn` of `AccessLogSettings` without `:*` at the end                                      |
| `Route`  | The method of `RouteKey` in capitals. `Route.find` looks for the stored form                             |

### Legacy create token tag

`Api.read` (`packages/aws/src/resources/api-gateway/api.ts`) strips `"notation:create-token"` (`CREATE_TOKEN_TAG`) from `result.Tags` via `withoutCreateTokenTag`. If no other tags remain, it returns `undefined` so deploy doesn't compare the tag with `Tags` in config. `Api.read` also computes `ExecuteApiSourceArn` via `executeApiSourceArn(key.ApiId!)`.

## SQS internals

### Queue deletion cooldown

`Queue.create` (`packages/aws/src/resources/sqs/queue.ts`) checks `getQueueUrl` before calling `CreateQueueCommand`. Otherwise, `CreateQueue` adopts an existing queue with matching name and attributes instead of failing. A successful lookup without a URL fails, as does a reply that can mean the caller lacks access. The create handler maps `sdk.QueueNameExists` to `ResourceAlreadyExistsError` and `sdk.QueueDeletedRecently` to `ResourceOperationPendingError` (`retryAfterMs: 5_000`).

### Attribute resets

Because `SetQueueAttributesCommand` cannot unset attributes, `Queue.update` maps any key present in `patch` with value `undefined` to its SQS default from `ATTRIBUTE_DEFAULTS`:

| Attribute                       | Default      |
| :------------------------------ | :----------- |
| `VisibilityTimeout`             | `"30"`       |
| `MessageRetentionPeriod`        | `"345600"`   |
| `DelaySeconds`                  | `"0"`        |
| `ReceiveMessageWaitTimeSeconds` | `"0"`        |
| `MaximumMessageSize`            | `"1048576"`  |
| `RedrivePolicy`                 | `""`         |
| `RedriveAllowPolicy`            | `""`         |
| `ContentBasedDeduplication`     | `"false"`    |
| `DeduplicationScope`            | `"queue"`    |
| `FifoThroughputLimit`           | `"perQueue"` |

`Queue.read` reads missing `RedrivePolicy` and `RedriveAllowPolicy` attributes as `""` so drift detection catches externally removed policies. On `CreateQueue`, `toAttributes` omits `""` values.

### Mapping polling

`LambdaEventSourceMapping` (`packages/aws/src/resources/lambda/lambda-event-source-mapping.ts`) coordinates transitional states and update resets:

- **Mutations** – The blueprint gives `ResourceInUseException` and `ResourceConflictException` of an update or delete the kind `retry`, so `mapToStandardError` turns them into `ResourceOperationPendingError`.
- **Polling** – `read` polls with `ResourceOperationPendingError` (`retryAfterMs: 1_000`) while `State` is in `TRANSITIONAL_STATES` (`Creating`, `Enabling`, `Disabling`, `Updating`, `Deleting`). `find` filters out mappings in `"Deleting"` state.
- **Update resets** – Omitted fields reset to defaults: `BatchSize` (`10` for SQS/MQ or `100` for streams), `MaximumBatchingWindowInSeconds: 0`, `Enabled: true`, `FunctionResponseTypes: []`, and `ScalingConfig: {}`.

`LambdaVersion` (`packages/aws/src/resources/lambda/lambda-version.ts`) can't tell from the answer of `PublishVersion` whether the call made a version, because Lambda returns the latest version when nothing changed since. Create therefore reads the function's `RevisionId`, lists the versions, and publishes with that `RevisionId`, so Lambda refuses the call if the function changed or someone published in between. It fails if the returned version was already in the list, or if the same process published it for another resource.

## IAM internals

`IAMPolicy` (`packages/aws/src/resources/iam/iam-policy.ts`) keeps one version of its document, because IAM refuses to delete a policy that has others. An update makes the new default version, then deletes the one that it replaced. If the delete has to wait, the callback context holds `{ replacedVersion }`, so the next attempt only deletes. If an update is interrupted between the two calls, the old version stays, and a user has to delete it before the policy can be destroyed. Deploy can't tell such a version from one that someone else made, so it never deletes it.

`IAMInstanceProfile` (`packages/aws/src/resources/iam/iam-instance-profile.ts`) needs a second call to add its role. Its create passes `{ attempt }` in the callback context once the profile exists. If IAM refuses the role, the create deletes the profile that it just made, because `requireCreateResult` stops the next deploy from taking it over. An update removes the old role before it adds the new one. Its callback context holds `{ attempt, removedRole }`, because a repeated attempt reads a profile with no role. If the new role can't be added within 10 attempts, or IAM refuses it, the update adds `removedRole` again and throws. If the process stops between the two calls, the old role isn't restored, and the next deploy adds the role in the config.

## SNS internals

`Topic` (`packages/aws/src/resources/sns/topic.ts`) is keyed by its generated `Name`. The calls take an ARN, which `topicArn` builds from the name, `region()` and `getAwsAccountId()`.

- **Ownership** – `CreateTopic` returns the ARN of an existing topic when the request matches it. `create` calls `GetTopicAttributes` first and throws a plain error when the topic exists. It does the same when `CreateTopic` reports different attributes or tags. The class has no `find` and sets `requireCreateResult`, so a topic left by an interrupted create is never taken over or deleted.
- **Attribute resets** – `update` calls `SetTopicAttributes` once for each attribute in `patch`. An attribute that config leaves out gets its value from `ATTRIBUTE_DEFAULTS`, and `""` removes `KmsMasterKeyId`. `create` sends only the attributes that differ from the defaults, because SNS refuses `ContentBasedDeduplication` on a standard topic.
- **Drift** – `read` leaves out `FifoTopic`, because drift in an immutable param replaces the resource.
- **Archive** – `delete` doesn't turn off `ArchivePolicy`. `DeleteTopic` then fails, and the archived messages stay.

## DynamoDB internals

`Table` (`packages/aws/src/resources/dynamodb/table.ts`) is keyed by its generated `TableName`. `packages/aws/src/resources/dynamodb-table-changes.ts` works out what to change.

- **One change at a time** – DynamoDB refuses a second change while the table is `UPDATING`. `settle` calls `nextChange`, which reads the live table and returns the next request. It sends each request once and polls every 3 seconds. After about a minute it throws `ResourceOperationPendingError`, with the sent requests in `callbackContext`.
- **Create** – `CreateTable` can't set expiry or point-in-time recovery, so `create` sets them once the table is active. If a setting fails, `create` throws `ResourceCreationUnknownError`, so the record stays `creating` and a later deploy neither takes over nor deletes the table.
- **Unset params** – The optional params have no `default`, and `read` skips those that config doesn't set. A param that config removes arrives in `patch` as `undefined`, and `nextChange` sets it back to DynamoDB's default.
- **Drift** – `read` leaves out `KeySchema` and `LocalSecondaryIndexes`, because drift in an immutable param replaces the resource. It leaves out `ProvisionedThroughput`, which auto scaling changes, and `AttributeDefinitions`, which an index that config doesn't manage adds to.
- **Index capacity** – `read` returns the capacity of an index as config has it. `nextChange` sends the capacity of an index that exists only if it differs from the one in the record, or if the record has none. The record keeps the old value until an update finishes, so a later deploy continues an update that stopped. `update` can't tell a reverted change from drift, so it doesn't set the capacity back if an update stops and config then returns to the recorded value.
- **Loss protection** – `rejectChange` refuses every replacement, a delete while deletion protection is on, and a removed `PointInTimeRecoverySpecification` while recovery is on.

## S3 internals

`Bucket` (`packages/aws/src/resources/s3/bucket.ts`) is keyed by its name. `bucketTarget` adds `ExpectedBucketOwner` to each call on an existing bucket, so S3 refuses the call if another account now owns the name.

- **Settings** – `SETTINGS` has a `read` and a `write` for each optional param. The params have no `default`. `read` fetches only the settings that config has, so a setting that config never had is neither compared nor changed. `update` writes the settings in `patch`. An undefined value there means that config stopped setting it, and `write` puts back what a new bucket has. `update` skips an undefined value that the record lacks too, because no finished deploy wrote it.
- **Create** – `create` calls `HeadBucket` first and throws a plain error when the name is taken, because `CreateBucket` in `us-east-1` can succeed for a bucket that exists. The class has no `find` and sets `requireCreateResult`. `BucketAlreadyOwnedByYou` after a free name means that the SDK repeated a request that had made the bucket, so `create` throws `ResourceCreationUnknownError`. Once the bucket exists, a setting that needs another try throws `ResourceOperationPendingError` with a callback context, so the next attempt skips `CreateBucket`. If S3 refuses a setting, `create` calls `DeleteBucket`, which fails if the bucket has an object.
- **Delete** – `delete` calls only `DeleteBucket`. It turns `BucketNotEmpty` into `ResourceDeletionRefusedError`.

`BucketPolicy` (`packages/aws/src/resources/s3/bucket-policy.ts`) is keyed by the bucket. `PutBucketPolicy` replaces a policy that exists, whoever wrote it:

- **Ownership** – `create` refuses a bucket that has a policy. `update` and `delete` compare the live policy with the recorded one and refuse any other. `update` returns early if the live policy already equals the config, which finishes an interrupted update. `read` throws on any other policy, because deploy records what a read returns, and the record says which policy is Notation's.
- **Comparison** – S3 rewrites a document, for example an account ID to an ARN. `samePolicy` (`s3-policy-document.ts`) compares a canonical form. After a role is deleted, S3 returns the role's unique ID, so `isRecordedPolicy` lets an unknown ID stand for a recorded role or user that the live policy lacks.

## ECS internals

### Values of containers

`ECSTaskDefinition` and `ECSDaemonTaskDefinition` are written by hand, because the generator can't protect a secret inside an object. They started as generated modules. When a blueprint changes, edit the schema and the calls by hand.

`sensitive` in a schema only hides a value in plans and events, and state keeps the config and the params of a resource as they are. So `hideContainerValues` (`packages/aws/src/resources/ecs/container-values.ts`) changes the config in the constructor, before the engine can read it. It replaces the value of each environment variable and log option with an scrypt hash, salted with the resource ID and the name. For a ref it adds a `map`, so the hash replaces the value once deploy knows it.

The process keeps the value of each hash in memory. `create` calls `revealContainerValues`, which puts the values back for the request and removes them from its error. If the process doesn't know a hash, `create` fails before the call. This happens when a deploy continues in a new process with params that it recorded earlier, and a value has changed since.

`VISIBLE_OPTIONS` lists the log options that stay as they are. **Add an option only if it can never contain a secret.** A read returns no containers, so the values that ECS returns never reach the engine.

## EventBridge internals

### Retry policy defaults

When `retry` is configured on a rule, `RuleGroup` (`packages/aws/src/event-bridge/rule-group.ts`) fills unset fields with EventBridge's defaults (`MaximumRetryAttempts: maxAttempts ?? 185`, `MaximumEventAgeInSeconds: maxEventAge ?? 86_400`). This ensures `read` comparisons against `ListTargetsByRule` match whether AWS returns or omits defaults.

### Target failure rollback

`PutTargets` and `RemoveTargets` can answer 200 and report target-level errors inside `FailedEntryCount` and `FailedEntries` rather than throwing. `EventBridgeRule` (`packages/aws/src/resources/event-bridge/rule.ts`) inspects every response with `assertNoFailedTargets`, and treats a failed entry as a failed call. When every failed entry is a `ConcurrentModificationException`, it throws `ResourceOperationPendingError`, so deploy tries the operation again.

Before creating, `EventBridgeRule` checks `describeRule` because `PutRule` changes an existing rule instead of failing. If `PutTargets` throws or reports failed entries, `deleteCreatedRule` deletes the rule before rethrowing. If rollback deletion fails, it throws `ResourceCreationUnknownError` so no targetless rule remains.

On `update`, `EventBridgeRule` lists live targets via `ListTargetsByRule`, page by page. It removes stale target IDs first so target swaps do not breach per-rule target limits, then calls `PutTargets`. On `delete`, it removes all existing targets before calling `DeleteRule`, which refuses a rule that has targets. Delete succeeds when the rule is already gone. `EventBridgeRule` also declares `blocksDeleteOf: [EventBus.type]`.

### Default event bus

`DefaultEventBus` (`packages/aws/src/resources/event-bridge/event-bus.ts`) calls `describeEventBus({ Name: "default" })` in both `create` and `read`. Its `delete` handler is a no-op so rules can reference its ARN without modifying or deleting the account's default bus.

### Compacted pattern diffing

`EventBridgeRule.deriveParams` compacts `config.EventPattern` using `compactJson` (`JSON.stringify(JSON.parse(json))`). `EventBridgeRule.read` applies `compactJson` to the `EventPattern` from `DescribeRule` so formatting differences never trigger spurious updates.
