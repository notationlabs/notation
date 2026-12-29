# AWS provider

Offline previews do not need AWS credentials. Live plans need credentials when they read AWS resources. Declaration functions under `blood/packages/notation/aws/` produce resource IDs and parameter maps, while `blood/packages/notation/aws/resources/` turns resolved `notation.Instance` values into signed HTTP calls through `curl`.

## Dispatch and transport

`Cloud.Live` in `blood/packages/cli/cloud.blood` strips durable value tags with `provider_input()`, dispatches any `aws/` type through `blood/packages/notation/aws/resources.blood`, and re-wraps outputs with `provider_output()`. IAM `CreateDate` and `RoleLastUsed`, plus API Gateway `CreatedDate`, bypass literal wrapping because the TypeScript durable codec expects typed date objects.

```mermaid [AWS operation dispatch and transport]
flowchart TD
  ENG["Blood engine (Cloud.Live)"] --> IN["provider_input() strips durable tags"]
  IN --> DISP["aws/resources.blood"]
  DISP --> PROTO{"Wire helper"}
  PROTO -- "SQS / EventBridge" --> JSON["json_call (x-amz-target)"]
  PROTO -- "Lambda / API GW" --> REST["rest_call (JSON path)"]
  PROTO -- "IAM" --> FORM["form_call (form + XML)"]
  JSON --> SEND["aws.send() retry loop"]
  REST --> SEND
  FORM --> SEND
  SEND --> CRED["signing() mutex cache"]
  CRED --> CURL["notation.run_curl() with SigV4"]
  CURL --> CLASS["Fault classification"]
  CLASS -- "transient" --> SEND
  CLASS -- "ok" --> OUT["provider_output()"]
```

`Client.Curl` in `blood/packages/notation/aws/client.blood` delegates HTTP and TLS to `notation.run_curl()` (`blood/packages/notation/curl.blood`), passing the request body on standard input and credentials in the child environment. Neither secrets nor function archives appear on the command line or in temporary files.

- **SigV4 signing** – Passes `--aws-sigv4 aws:amz:<region>:<service>` and expands `%AWS_ACCESS_KEY_ID`, `%AWS_SECRET_ACCESS_KEY`, and optional `%AWS_SESSION_TOKEN` via `curl` variables with `--disable` to skip `~/.curlrc`.
- **Global IAM endpoint** – Routes IAM calls to `iam.amazonaws.com` and signs them for `us-east-1` regardless of `AWS_REGION`.
- **Percent-encoded paths** – Re-escapes `%` in the URL path as `%25` while sending the original path via `--request-target` so `curl` matches the AWS SDK's double-encoded SigV4 canonical URI.
- **Connection errors** – Maps HTTP status zero with `curl` exit code 6 or 7 to `.Refused` because the request never left the host. Other status-zero failures become `.Unknown` so the engine runs [recovery](./recovery.md) before retrying a create.

## Identity and session caching

`notation.aws.settings()` in `blood/packages/notation/aws/credentials.blood` selects credentials lazily on the first signed call, so a plan that makes no AWS requests never opens a profile.

| Environment state | Identity source for a Blood app |
| :--- | :--- |
| Explicit profile set | Runs AWS CLI `configure export-credentials` |
| Access key and secret set | Uses exported environment variables |
| Only one key variable set | Fails with `.Refused` naming the missing variable |
| No profile or key variables | Falls back to the default AWS CLI profile |

For TypeScript apps, `app_settings()` uses a complete exported key pair directly unless a profile is set. In all other cases, the app’s TypeScript CLI asks the AWS SDK for credentials. No AWS CLI is required.

For Blood apps using a profile, `from_profile()` clears any ambient `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` from the cached child environment before injecting the exported version-1 JSON credentials. A shared mutex caches the session across concurrent calls and refreshes it when expiration is within 300 seconds. Expired responses fail immediately instead of sending doomed requests.

## Wire formats and error mapping

Three helpers in `blood/packages/notation/aws/client.blood` construct `Call` values over `notation.aws.send()`:

| Helper | Wire format |
| :--- | :--- |
| `json_call` | `POST` with `x-amz-json-<version>`, `x-amz-target`, and JSON body |
| `rest_call` | HTTP method and resource path with JSON body on writes |
| `form_call` | `POST` with `application/x-www-form-urlencoded` body and XML response |

`json_call` marks operations containing `.Get`, `.Describe`, or `.List` as queries. `form_call` marks actions starting with `Get` or `List` as queries. The retry loop uses that flag because AWS sends reads over `POST`, where a `5xx` error on a write must fail as `.Unknown` rather than retry blindly.

`error_of()` parses JSON `__type` suffixes after `#`, HTTP `x-amzn-errortype` prefixes before `:`, or XML `<Code>` and `<Message>` tags. Any `InvalidSignatureException` or `SignatureDoesNotMatch` body is replaced with a static message because AWS echoes the signed request and session token in the raw error.

| AWS condition | Engine fault or action |
| :--- | :--- |
| Missing resource error | Returns `.NotFound` |
| Already exists error | Returns `.Exists` |
| Lambda conflict on create with existing text | Returns `.Exists` |
| Recently deleted queue | Retries after 5 seconds |
| Lambda role not yet assumable | Retries after 1 second |
| Throttling, conflict, or query service error | Retries after 10 seconds |
| Non-query server error | Returns `.Unknown` |

The client maps `ResourceNotFoundException`, `NoSuchEntity`, `NoSuchEntityException`, and `NotFoundException` to `.NotFound`. For SQS, `QueueDoesNotExist` and `AWS.SimpleQueueService.NonExistentQueue` mean missing only with HTTP 400 and the message “The specified queue does not exist.” The longer message can indicate a permission problem. For API Gateway, Blood attempts takeover after a create conflict only when the provider reports a duplicate route key or stage name. The specific 409 conflict for a concurrent modification is retryable. Other existing-resource detection covers `ResourceAlreadyExistsException`, `EntityAlreadyExists`, `EntityAlreadyExistsException`, `QueueNameExists`, `AWS.SimpleQueueService.QueueNameExists`, and Lambda `ResourceConflictException` on `POST` when the message contains `already exist`. `QueueDeletedRecently` waits 5 seconds, IAM role propagation waits 1 second, and throttling or query-only transient errors wait 10 seconds. Retries stop after `MAX_OPERATION_ATTEMPTS` (30 attempts in `blood/packages/notation/resource.blood`) and fail as `.Refused`.

## Resource normalization and adoption

Resource modules under `blood/packages/notation/aws/resources/` align live AWS responses with declared `notation.Kind` schemas and guard against destructive or silent drift.

| Resource module | Normalization and safety mechanism |
| :--- | :--- |
| `function.blood` | Verifies ZIP SHA-256 before upload and polls reads until `Active` or `Inactive` with no update in progress |
| `role.blood` | Decodes XML entities, percent-decodes `AssumeRolePolicyDocument` JSON, and wraps dates with `date_value` |
| `queue.blood` | Calls `find` before `CreateQueue` so an existing queue fails with `.Exists` instead of silent adoption |
| `mapping.blood` | Paginates `find` while skipping `Deleting` mappings and polls pending states until settled |
| `gateway.blood` | Converts camelCase API fields recursively to PascalCase and checks duplicate names during `find` |
| `rule.blood` | Calls `DescribeRule` before `PutRule` and deletes the rule if `PutTargets` fails |

Several modules handle AWS API asymmetries that would otherwise cause spurious updates or secret exposure:

- **Lambda environment secrets** – `GetFunction` returns plaintext values. `read_environment()` replaces declared credentials with their `$$credential` markers and marks undeclared keys as `[undeclared]`. On updates affecting `Environment`, `Cloud.Live` calls `inherit_environment()` to fetch unchanged secrets inside the provider call only, then runs `hide_inherited()` if AWS echoes invalid input. See [Secrets Engine](./secrets-engine.md) for marker preservation across plans.
- **Lambda clearing and tags** – Empty `Environment.Variables` or empty `VpcConfig` arrays are sent explicitly because omitting them leaves existing AWS values intact. Configuration updates call `read()` before `PUT /code` so Lambda accepts new code only after configuration settles. Tags sync through separate `DELETE` and `POST` calls against `/2017-03-31/tags/`.
- **SQS attributes** – SQS accepts all attribute values as strings and cannot delete an attribute. `queue.blood` parses JSON scalars on reads and writes documented service defaults when a parameter leaves code.
- **API Gateway stages** – `gateway_settings.blood` strips the legacy `notation:create-token` tag, drops the companion throttling limit AWS auto-populates when only one limit is declared, and rejects removing a stage `Description` or a single default throttling limit because API Gateway cannot unset them.
- **EventBridge target failures** – `PutTargets` and `RemoveTargets` can return HTTP 200 with a non-empty `FailedEntries` list. `rule.blood` retries only when every failed entry is `ConcurrentModificationException`, and fails `.Unknown` if target setup fails and rollback deletion also fails.
