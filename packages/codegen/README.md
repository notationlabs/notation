# Generate a resource

Use the installed blueprint for the calls, request and response mappings, keys, types, errors and update rules. Record notation's decisions in JSON. The same decisions give the TypeScript resource and, with `"blood": true`, the [Blood resource](#blood-resources).

The [Flagship app](../cloudflare/src/resources/flagship/flagship-app.resource.json) uses the module name `flagship-app`. Its [example](../cloudflare/test/resources/flagship-app.example.ts) supplies configs for the shared live test. From the repository root, run

```sh
node packages/codegen/src/cli.ts generate packages/cloudflare/src/resources/flagship/flagship-app.resource.json
node packages/codegen/src/cli.ts check
```

`generate` formats and writes the module and live test registration, then typechecks the package unless only the blueprint version changed. `check` compares each generated file with the expected output without writing. Pass it a decisions file to check just that resource and the Blood files.

## Decisions

Put `<module>.resource.json` in `packages/<provider>/src/resources/<service>/`. Use the blueprint ID's service and the kebab-case class name. The [schema](src/decisions.ts) rejects unknown keys. Use JSON values throughout.

| Key                                                  | Meaning                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `blueprint`                                          | Required installed ID, such as `cloudflare/flagship/app`                                                                                                                                                                                                                                  |
| `deletes`                                            | Required. Name the data lost on delete, or use `false` for no loss                                                                                                                                                                                                                        |
| `level`                                              | `standard` by default, `core` or `untested`. Untested disables replacement and has no live test                                                                                                                                                                                           |
| `cost`                                               | Use `true` if the live test makes something that the provider bills for. The test then gets the tag `cost`, and no command runs it                                                                                                                                                        |
| `name`                                               | Class name, by default the service and blueprint name together                                                                                                                                                                                                                            |
| `key`                                                | For AWS, other fields that identify the resource, such as `["UserName"]`, if the service gives it an ID that the calls don't take. See [ownership](#ownership-and-changes)                                                                                                                |
| `newKeyEvidence`                                     | Evidence that a successful create always returns a fresh ID. Codegen asks for it when the blueprint doesn't say what a conflict does, and a unique alternate lookup or uncertain create note exists, an AWS create takes a name, or its own name doesn't say that it makes a new resource |
| `replayToken`                                        | For AWS, the path of the create's idempotency token, such as `ClientToken`, if the create returns an existing resource only for a repeated token. Each create then sends a new token, even if `omitRequests` leaves the path out of other calls. Needs `newKeyEvidence` too               |
| `acceptCreateRace`                                   | Allows a create that overwrites or returns an existing resource, with evidence in `createEvidence` and `readEvidence`. See [ownership](#ownership-and-changes)                                                                                                                            |
| `listEvidence`                                       | For AWS, evidence that a call keeps the other entries of a list that the request leaves out. See [lists](#aws-resources-in-a-list)                                                                                                                                                        |
| `createCall`, `readCall`, `updateCall`, `deleteCall` | Choose a call by its exact name when the blueprint offers alternatives for the operation, such as a call for an account or a zone. Each call must send the whole key of the resource                                                                                                      |
| `readList`                                           | For AWS, the list that has the resource, such as `MetricAlarms`, if the read returns several kinds of resources in separate lists. See [reads](#reads-that-find-the-resource-in-a-list)                                                                                                   |
| `laterReadCalls`                                     | For AWS, calls that read fields which `readCall` doesn't return. Some need `laterReadEvidence` too. See [several calls](#several-calls-for-an-operation)                                                                                                                                  |
| `updateCalls`                                        | The calls that update the resource, in the blueprint's order. See [several calls](#several-calls-for-an-operation)                                                                                                                                                                        |
| `keyFields`                                          | For AWS, inputs to add to the key, such as `["clusterArn"]`, if the calls need more than the blueprint's key. See [more than the key](#calls-that-need-more-than-the-key)                                                                                                                 |
| `leftOutCalls`                                       | The calls that an update can need first, but that the resource doesn't make, each with evidence. See [several calls](#several-calls-for-an-operation)                                                                                                                                     |
| `omitRequests`                                       | Optional request paths to leave out. A path can have no field, such as Scheduler's `["ClientToken"]`, or a field that only the update sends, as below. Required arguments cannot be omitted                                                                                               |
| `omitFields`                                         | The fields that the resource can't manage, such as `["Config.Port"]`. See [objects](#objects-with-a-member-that-the-resource-cant-manage)                                                                                                                                                 |
| `omitEvidence`                                       | For each whole field in `omitFields`, the evidence that an update keeps its value, if the blueprint doesn't say. See [objects](#objects-with-a-member-that-the-resource-cant-manage)                                                                                                      |
| `sendBack`                                           | For AWS, each whole field in `omitFields` that an update reads and sends back, with the evidence that the read returns all of it. See [objects](#objects-with-a-member-that-the-resource-cant-manage)                                                                                     |
| `exclusive`                                          | Pairs of settings that an update can't send together. See [settings that the config leaves out](#settings-that-the-config-leaves-out)                                                                                                                                                     |
| `emptyWhenUnset`                                     | For AWS, each object in which a read returns `{}` for a member that isn't set, with the evidence. The read then leaves out such members                                                                                                                                                   |
| `secrets`                                            | Which values are secrets that the blueprint doesn't mark, such as `{ "AuthToken": true }`. See [secrets](#secrets)                                                                                                                                                                        |
| `documents`                                          | For AWS, the JSON inputs in which the service accepts any JSON, with the evidence. See [JSON](#json-without-a-known-shape)                                                                                                                                                                |
| `unordered`                                          | For AWS, the lists whose order has no meaning to the service, with the evidence. See [lists](#lists-without-an-order)                                                                                                                                                                     |
| `sendValues`                                         | For providers other than Cloudflare, a fixed value for an option that no field has, such as `force` of `DeleteService`. See [fixed values](#fixed-values-in-a-request)                                                                                                                    |
| `applyImmediately`                                   | For AWS, whether a change is made at once (`true`) or can wait for the maintenance window (`false`), if a call has a param such as `ApplyImmediately`                                                                                                                                     |
| `tags`                                               | For AWS, how to change the tags, as [below](#tags-of-aws-resources). `false` leaves them out of the resource                                                                                                                                                                              |
| `outputs`                                            | Additional top-level output fields to expose by blueprint name. Keys are automatic                                                                                                                                                                                                        |
| `beforeDelete`                                       | A call that an AWS delete needs while the resource is in some states, or `false`. See [calls before a delete](#calls-before-a-delete)                                                                                                                                                     |
| `blocksDeleteOf`                                     | The types of the resources that can't be deleted while this one exists, each with the evidence. See [deletes in order](#deletes-in-order)                                                                                                                                                 |
| `rejectReplacement`                                  | Loss protection message. By default protect replacements when `deletes` names data                                                                                                                                                                                                        |
| `deletionRefused`                                    | Advice to append when the provider refuses deletion                                                                                                                                                                                                                                       |
| `completeList`                                       | For providers other than AWS, the evidence that deploy sees every entry of a list without pages that codegen can follow. See [lists](#reads-that-find-the-resource-in-a-list)                                                                                                             |
| `notFoundEvidence`                                   | For providers other than AWS and Cloudflare, the evidence that a 404 means only that the resource is missing, if the blueprint doesn't say. `false` treats a 404 as an error. See [404 answers](#404-answers)                                                                             |
| `parentCall`                                         | With `notFoundEvidence: false`, a call that reads something else in the same parent. See [404 answers](#404-answers)                                                                                                                                                                      |
| `deletedWhenSet`                                     | Output that is set once the provider has deleted the resource, such as `deleted_at`. A read that returns it then counts as missing                                                                                                                                                        |
| `deletedStates`                                      | The values of a state that mean the resource is gone, such as `{ "State": ["deleted"] }`, if the blueprint doesn't say. Use `{}` if the read never returns a deleted resource, or if deploy must not make it again, such as a revoked certificate                                         |
| `waitStates`                                         | The values of a state that mean the resource is still changing, such as `{ "State": ["creating"] }`, if codegen can't tell. Use `{}` to wait for no state                                                                                                                                 |
| `failedStates`                                       | For providers other than AWS and Cloudflare, the values of the field of `waitStates` that mean that a create or an update has failed, such as `{ "status": ["BUILD_FAILED"] }`. Use `{}` for none                                                                                         |
| `waitForDelete`                                      | Whether deploy waits after a delete until a read no longer finds the resource, if the blueprint doesn't say. See [waits](#waits)                                                                                                                                                          |
| `missingReasons`                                     | For AWS, the reason with which a read lists a missing resource among its failures, such as `{ "failures[].reason": ["MISSING"] }`. See [reads](#reads-that-find-the-resource-in-a-list)                                                                                                   |
| `readLagsCreate`, `readLagSeconds`                   | Override the blueprint's create and update lag for the direct read. Flagship's reported delay applies only to listing apps                                                                                                                                                                |
| `blood`                                              | Use `true` to generate the Blood resource too                                                                                                                                                                                                                                             |
| `fields`                                             | Decisions by top-level blueprint field name, as below                                                                                                                                                                                                                                     |

A field can specify its public `name`, a string `pattern` as a regular expression without delimiters, or a `rejectReplace` message for a forbidden change to a fixed field. If codegen can't make the call that changes a field, a change replaces the resource. This happens if the call is in another blueprint, or if the blueprint doesn't say where the call takes the value. It also happens if the update sends the field but the blueprint doesn't say that it changes it. The update then repeats the value from the config. Set `replace: true` to accept that, or `rejectReplace` to refuse the change. Codegen refuses both if `updateCalls` could name a call that sends the field. If the blueprint names an update that the resource makes for other fields, first check that the update keeps this field when a request leaves it out. Cloudflare's `account_id` comes from the configured account and cannot change. Use `external: true` only for references the caller supplies directly, including references inside an object.

For optional inputs, `default` describes the read when unset. Use `null` when the provider returns null. Codegen uses the blueprint's read default and clear request when present. An update with `onOmittedFields: "removed"` clears omitted fields. A PUT alone gives no such guarantee. Otherwise set `clear` to the value to send, use `clearByOmission: true` when known, or rule out removal. With `required: true`, the config must always have the field. With a message in `rejectClear`, the config can leave out the field until it has been set, and deploy then refuses to remove it. For example, a Secrets Manager secret can have no `Type`, but it isn't known how an update removes one. `rejectClear` covers the removal of the whole field, but not of a member inside it. If the update requires a field, the config can leave it out only with `clear`, or with `rejectClear` if the update sends no other field of the config.

An update can send a field that the create can't, such as `enabled` of a keyless certificate. The resource has no param for such a field. If the blueprint says that the update keeps the fields a request leaves out, codegen leaves the field out. If the blueprint doesn't say, add the field's request path to `omitRequests`. Then an update might reset a value that was set outside deploy, so document that the resource doesn't manage the field. Codegen refuses the resource if the update requires the field or clears it. To manage the field, write the resource by hand.

An AWS field can hold bytes, such as a certificate. Set `text: true` if its value is always text, which a request sends as UTF-8. Codegen refuses other bytes, because the config can't hold them.

Use `writeOnly: true` for an input the read omits. This includes an input that the read returns only in the entries of a list, such as the security groups of an RDS instance. Document that deploy cannot detect drift in it. For providers other than AWS and Cloudflare, use it too for an object to which the provider adds its own defaults, because deploy would update the resource each time. Sensitive string inputs are automatically marked sensitive and excluded from reads. Some blueprints don't mark a secret as sensitive, and deploy would then write its value to the state as text. Codegen asks for a decision if a name looks like a secret, such as `MasterUserPassword`, or if a value without a known shape is next to a secret in an object. Answer in [`secrets`](#secrets). The provider checks conditions the generated schema cannot express.

Cloudflare can return an input in another form than the request had, and deploy would then update the resource each time. If a live test shows this, use one of these, with the evidence:

- `storedAs: { "form": "html", "evidence": "…" }` if Cloudflare stores characters such as `&` as HTML, or the form `"lowercase"` if it ignores the case. The read returns the value from the config if both have the same form. Blood supports only `"html"`.
- `addedMembers: { "webhooks[].name": "<evidence>" }` if Cloudflare adds a member that the blueprint lacks to an object. The read leaves it out.

Use `resetByUpdate` on a Cloudflare input that the resource's only update resets and can't send, such as `paused` of a Zone Lockdown rule. Its text is the evidence. Deploy then refuses an update if the config has a value other than the default, or if the live resource has one that the blueprint returns. Deploy can't see a value that the blueprint doesn't return, so say in the docs that an update loses it.

## 404 answers

A 404 can mean that the resource is missing, but also that its parent is missing or that the token can't see it. If deploy takes the last two for a missing resource, it creates the resource again. So codegen asks for `notFoundEvidence` if the blueprint of another provider doesn't say what a 404 means.

Without such evidence, use `false`. Deploy then fails on a 404, and a delete reads the resource again before it gives up. To let deploy recognise a resource that was deleted elsewhere, set `parentCall` too, such as the list of an app's volumes. After a 404, deploy makes this call, and takes the resource for missing only if it succeeds, because the token can then see the parent. The call must take every parent in the key.

## Add a provider

AWS and Cloudflare have code of their own in the generator. All other providers share the same path, which needs a Blueprints package named `@notation/blueprints-<id>`. From the repository root, run

```sh
pnpm exec pok provider add github
```

The command writes `packages/github` with a client for each service, the helpers of the live tests, and an overview page. It also registers the package for releases. Use `--blueprints file:<tarball>` to try a Blueprints package that isn't on npm. Run the command again after an update of the Blueprints package, to add the clients of new services. It doesn't change files that exist.

Before you release the package, do these by hand:

- Describe the token and its permissions in `docs/providers/<id>/overview.md`.
- Export `providerCredentials` and `checkCredentials` from `src/resources/index.ts`, as [Cloudflare](../cloudflare/src/resources/credentials.ts) does, if the API can say who the token belongs to. Deploy then shows the account before it changes anything.
- Add `NOTATION_E2E_<ID>_ACCOUNT` and the token to the environment of the live tests. Examples import `account` from `test/e2e.ts` and use it as the owner of what they create. The tests are skipped without this variable, so a token in the shell alone never changes an account.

The generator reads these facts from the blueprints of such a provider:

- The client returns the JSON answer as it is. If a call maps a response header, the answer is at `body`.
- A resource can be read from a list, such as `$[]`, `volumes` or `edges[].node`. The generated code reads every page, and fails if the list has more entries than the call can return. The generator refuses a list that could hide the resource. That's a list that takes a field outside the key, one with no next page that the generator can follow, or one with an unmapped parameter that could hide entries, such as `includeDeleted`. For the last two, look in the provider's documentation, because a blueprint can lack the paging. Then set `completeList` to the evidence that no entry is hidden. The read also fails if the answer has no list, or if the entry has the ID of the resource but another form of its parent, such as an ID instead of a name.
- A top-level output named `deletedAt` or `deleted_at` counts as `deletedWhenSet`, as it does for Cloudflare.
- If a GraphQL delete has no `not found` error, a failed delete reads the resource, and succeeds if it's gone.
- If the read has `nullWhen` for an optional input that an update can change, and its text says that the input isn't set, `default` is `null` unless the decisions set it.
- A secret that the create returns, such as the value of an API key, becomes a credential of the resource. State never holds it, and another resource takes it with `key.credentials.Secret`. Sensitive inputs can be strings, a `map<string, string>` such as environment variables, or a `map<string, json>`. Plans hide such a map as a whole.
- Codegen asks in `secrets` about each value that the create returns and whose name looks like a secret. Use `true` to pass it on as a credential. For a value that isn't a field of the blueprint, only `false` is possible, and the resource then loses it.
- `omitFields` can leave out a whole optional input, such as a network policy that a resource of its own manages. The generator refuses this if an update might reset the input, unless `omitEvidence` says why nothing can get lost, such as for an option that belongs to a single request.
- `omitFields` can also leave out a secret that the create returns. The resource then loses it, so say in the docs where else to get it. Codegen asks for this if the create doesn't always return the secret.
- Errors say whether the request was sent, and whether it was rate limited. Without an answer, or with an answer such as a GraphQL error with status 200, a create has an unknown outcome unless the blueprint sets `callMayHaveApplied`.
- A GraphQL call has no 404, so its blueprint must record the `not found` error of the read and the delete.

## Included and optional AWS services

The `package.json` of `@notation/aws` decides whether a service is included or [optional](../../docs/providers/aws/overview.md#optional-services), and the decisions don't repeat it. For an optional service, codegen uses the client in `src/resources/<service>/client.ts`, sets `provider` to `@notation/aws/resources/<service>`, and loads the values of the blueprint package with `optionalPackage`. Add a new service with `pok aws add <service>` before you generate its resources.

## Reads that find the resource in a list

Many services have no call that reads a single resource. Codegen can then use a call that lists resources, such as `DescribeSubnetGroups`. The read asks for the resource by its key if the call allows it, goes through the pages, and returns the entry with the same key. It fails if an entry has the key in another case, because deploy would otherwise create the resource again.

Cloudflare numbers the pages of many lists. Codegen can follow them only if the answer says how many pages it has. An entry moves to an earlier page when one before it is deleted, so the read goes through several pages a second time before it takes the resource for missing. Any other Cloudflare list needs `completeList`, the evidence that one answer has every entry, such as a sentence of Cloudflare's documentation. Otherwise a resource that isn't in the answer would look gone, and deploy would create it again. Such lists include one that returns its pages by a cursor, and one whose blueprint has no pages.

A list can also take a filter, such as the mode of an access rule. Add it to `omitRequests` only if the list has every resource without it. If the list shows a new resource only after a while, set `readLagsCreate`.

A parameter in the path of a Cloudflare call, such as the Worker of a build trigger, must be in the key. `omitRequests` can't leave it out.

The request and the entries can each have a part of the key. For example, `ListGroupsForUser` takes the user and returns the groups. The entries can also be the keys themselves, such as the URLs that `ListApprovedOrigins` returns.

Codegen refuses a list whose entries lack the key, or whose next page it can't find. Options of a read that don't decide which resource it finds, such as `MaxResults` and `Filters`, need no entry in `omitRequests`. If a request can send a field at two paths, `omitRequests` can name all but one of them.

A read can return each kind of resource in its own list, as `DescribeAlarms` does for metric, composite and log alarms. Set `readList` to the list of the kind that the resource has, and choose the calls of the same kind in `createCall` and `updateCalls`. The read asks for every kind, and fails if the key belongs to another kind. An update and a delete read the resource first, and fail if another kind has the key by then. Codegen can send only a list option that has known values, such as `AlarmTypes`. Check that the service needs no other option to return every list. Check its permissions too, and cover them in `readEvidence`. For example, `DescribeAlarms` returns composite alarms only to a role that may call it on `*`. With less, the read might miss a composite alarm, and the create might overwrite it. Say in the resource's docs which permission the read needs.

Some reads return the tags or other parts of the resource only on request, such as `DescribeServices` of ECS with `include: ["TAGS"]`. The generated read asks for every value of `include`, and sets an option such as `IncludeTags` if deploy compares that part. It never asks for a secret, or for an input that no update changes, so add an option such as `includeValue` of `GetApiKey` to `omitRequests`. The options that codegen sends can't be in `omitRequests`.

A read that takes a list can answer without an error and list what it couldn't read, such as `failures` of `DescribeServices`. Codegen then asks for `missingReasons`, the values that mean that the resource doesn't exist. With any other failure, the read throws, because deploy would otherwise take the resource for missing and create it again. Use only a value that the provider's docs give this meaning. If a value is missing here, a read of a deleted resource throws, and a delete can't finish. Use `{}` if the service leaves a missing resource out of the failures, or doesn't say how it reports one.

An idempotency token that a call requires gets a new random value for each request.

## Calls that need more than the key

Some AWS calls need an input that the blueprint's key doesn't contain. `keyFields` adds such an input to the key. The config must then contain it, each call that can take it sends it, and a change replaces the resource.

For example, an ECS service has an ARN, but its calls look for it in the default cluster unless they also get `clusterArn`. Without the cluster, the service could look missing. Codegen asks for a field like this if it refers to another resource, and both the read and the delete take it. It doesn't accept the field in `omitRequests`. It refuses a field that an update can change, such as the task definition of the service, because that doesn't identify the resource.

## Fixed values in a request

Some AWS calls have an option that isn't a field of the resource. For example, `DeleteService` refuses an ECS service that still has tasks, unless the request has `force`. `sendValues` gives such an option the same value in every request:

```json
"sendValues": [
  {
    "call": "DeleteService",
    "path": "force",
    "value": true,
    "evidence": "It stops only the tasks of the service."
  }
]
```

`evidence` says why the value affects only this resource. Codegen can't check that, so think about what each call does with the value:

- A delete must not remove something that deploy didn't create, as `DeleteOdbNetwork` does with `deleteAssociatedResources`.
- A create must not overwrite an existing resource, as `PutParameter` does with `Overwrite`. What the blueprint says about a taken name doesn't count for a create with a fixed value, so codegen asks for `acceptCreateRace`, or for `newKeyEvidence` if the service assigns the key.
- A read must return the resource in every state, and must not return the resource of someone else. Otherwise deploy could create it again, or take it over.

If a call is both the create and the update, set `operation` to the one that sends the value, such as `"update"` for `Overwrite`.

Codegen refuses a value of another type, an option that a call maps to a field of the resource, and the options that it sets itself, such as `ClientToken`.

## AWS resources in a list

Some calls take a list of resources, such as `RegisterTargets` with `Targets`. Each request then sends a list with only this resource.

Calls such as `AddListenerCertificates` and `RemoveTags` change only the entries that they get. Another call could replace the whole list, and remove entries that deploy didn't create. Codegen asks for `listEvidence` that a call such as `SetRulePriorities` keeps the entries that the request leaves out, and names every call that needs it. Write the resource by hand if the call replaces the list.

## Several calls for an operation

A blueprint can list several calls for an operation. Read what each call does, and then choose the ones that the resource needs:

- `updateCalls` lists the update calls. Each is made only when one of the fields that it changes differs. Codegen refuses the list if it leaves out a call that could send a changed field of the config. Set it to `[]` if none of the calls changes a field of the resource. If the blueprint doesn't say where a call takes the field, the decisions say [what a change does](#decisions) instead.
- A field can have one call that sets it and another that removes it, such as `PutRolePermissionsBoundary` and `DeleteRolePermissionsBoundary`. List both in `updateCalls` if the config can leave out the field. Its `default` is then `null`, and deploy also removes a value that someone else set. Codegen accepts the second call only if it takes just the key and changes no other field, and if the blueprint says that a read leaves out the field when it isn't set.
- An update can need another call first, such as `UpdateCrawler`, which fails while the crawler runs, and `StopCrawler`. Codegen can't make a call that changes no field of the resource, so it refuses `updateCalls` if a call in it needs such a call. If the other call is conditional, you can name it in `leftOutCalls`, with the evidence that the update usually works without it and otherwise fails with an error. For example, `{ "StopCrawler": "…" }`. Write the resource by hand if the call is usually needed, such as `DetachVolume` before `AttachVolume`.
- `readCall` chooses one of the read calls. Codegen refuses it if it doesn't return a field that an update can change, unless the decisions say that the field is `writeOnly`.
- `laterReadCalls` lists read calls for fields that `readCall` doesn't return, such as `GetKeyPolicy` for the policy of a KMS key. Each of them must take the full key and return a single resource. If such a call doesn't find the resource, the deploy fails, because `readCall` has found it. If the blueprint has a condition for such a call, set `laterReadEvidence` to the evidence, for each such call, that it succeeds for every resource that the config can describe, such as `{ "DescribeFleetPortSettings": "…" }`. For example, `GetGroupConfiguration` of Resource Groups fails for a group with a query, so a resource that can describe such a group can't use it. Deploy waits only for a state that `readCall` returns. If a later call can still return old values after an update, `readLagSeconds` must cover that delay too. If it can't find a new resource at first, the deploy fails after the create, and the next deploy continues.
- `createCall` and `deleteCall` choose the call that creates or deletes the resource. Codegen leaves out the other calls only if the blueprint says that they are conditional, such as a call that stops a running resource [before a delete](#calls-before-a-delete). The resource then has no field for a value that only the left-out calls can set.
- A create can have different calls for different kinds of a resource, such as `CreateKey` for a KMS key and `ReplicateKey` for a replica. Choose one of them with `createCall`. First check that the conditions of the calls exclude each other, because codegen leaves out the other calls. The generated resource then creates only that kind, so give it a `name` that says so if needed. If the service assigns the key, codegen also asks for `newKeyEvidence`, because such a call can take something from another resource. For example, `CreateCapacityReservationBySplitting` makes another reservation smaller.

Codegen refuses a Cloudflare update with `POST` or `DELETE`, unless the create makes the same call, because it might add to the value instead of replacing it. For a provider with a package of its own, such as `packages/fly`, it accepts a `POST` that changes a single value, or a list or map of which the blueprint says that the call removes omitted entries. For any other list or map, and for a `json` field, it asks for `membersEvidence`.

A call can answer without an error and list what it failed for, such as `Unsuccessful` of `DeleteVpcEndpointConnectionNotifications`. The generated resource then throws, with these differences:

- If a delete lists a failure, it reads the resource, and doesn't throw if the resource is already gone. A delete that is repeated while the service still deletes the resource can throw, and a later deploy finishes it.
- Codegen refuses a create that can return the ID of the new resource together with failures, unless the read returns the same list. Deploy would lose the resource if the create threw, and would otherwise report a failed input as made.
- A create with a key from the config throws. If the service made the resource anyway, the next deploy refuses to take it over, so delete it yourself first.

Codegen recognises the list by its name, such as `failures`, `Unsuccessful`, `Errors` or `InvalidLabels`. It ignores a list that the read returns too, because that is a part of the resource's state. For a Cloudflare call, it recognises such a name directly inside `result`, and `success: false` there. Check the generated code if a call uses another name, puts the list inside another object, or reports a failure as `false`, such as `success` of `DeleteQueryDefinition`.

Codegen refuses an update that only adds to or removes from a value, such as `AddPrincipals`, because the service would keep an entry that was removed from the config.

If an update takes a field that it isn't known to change, such as the type of the resource, it sends the value from the config. The value is the same as in the create, because a change of the field replaces the resource. Codegen repeats an object only if the update requires it, because the update might not take all of its members. It repeats a token, a version or a condition only if the update requires it, because such a value belongs to a single request.

A repeated field can select where the service looks for the resource, such as the cluster of an ECS service. The read and the delete send only the key. Without the field, they could miss the resource, which deploy would then create again, or find another one. If one of these calls can also take the field, codegen asks for `keyOnlyEvidence` in its decisions. This is the evidence that the key is enough for every value of the field. If the key isn't enough, add the field to [`keyFields`](#calls-that-need-more-than-the-key) instead.

If an update or a delete requires an output of the resource, such as `LockToken`, deploy reads the resource first and sends the value from that read.

## Calls before a delete

Some resources can be deleted only after another call. For example, ECS deletes a revision of a task definition only if it is deregistered. If the blueprint says that the delete depends on such a call, codegen asks for `beforeDelete`:

```json
"deleteCall": "DeleteTaskDefinitions",
"beforeDelete": {
  "call": "DeregisterTaskDefinition",
  "when": { "status": ["ACTIVE"] },
  "evidence": "It deregisters only this revision, and a running task doesn't prevent the delete."
}
```

The delete reads the resource, and makes the call if the field in `when` has one of the values. For a boolean field, use `"true"` or `"false"`. If the blueprint says how to poll the call, the delete waits for its result. The call gets the key, and the values in `send`, such as `{ "state": "DISABLED" }` for `UpdateJobQueue`.

`evidence` says why the call affects only this resource, and why the service doesn't then refuse the delete for another reason. Otherwise a failed delete would leave the resource stopped. For example, an accelerator with a listener is disabled first, and then can't be deleted. Take extra care with a call that can't be undone, such as `DeregisterTaskDefinition`.

The resource still exists after the call, so its state then, such as `INACTIVE`, can't be in `deletedStates`. Codegen checks this only if the blueprint says how to poll the call. With the wrong state there, an interrupted delete would leave the resource behind.

Use `false` if the call would stop or remove something that a person should decide about. The delete then fails in these states. Codegen refuses a call that turns off a protection against deletion, because the protection is there to make a delete fail. For a Cloudflare resource, `false` is the only answer.

## Deletes in order

Some resources can't be deleted while another resource uses them. For example, AWS refuses to delete a VPC that has an egress-only internet gateway. Destroy always deletes the gateway first, because its config refers to the VPC. But if a change replaces the VPC, deploy leaves the gateway in place, and AWS refuses to delete the VPC. Name the type of the VPC in the decisions of the gateway, with the evidence:

```json
"blocksDeleteOf": {
  "aws/ec2/EC2Vpc": "AWS refuses to delete a VPC that has an egress-only internet gateway, as the user guide of Amazon VPC says."
}
```

Deploy then deletes the gateway before the VPC, and creates it again after the new VPC. So name only a resource

- that the provider refuses to delete while this one exists, or
- whose delete also removes this one, so that it has to be created again.

Without such evidence, leave it out, because deploy would delete this resource for no reason. That can lose data or interrupt traffic. A reference alone isn't evidence, and neither is a `whenDeleted` in the blueprint that says something else, such as that this resource keeps the ID of the deleted one. Loss protection still applies. If this resource can't be replaced, deploy refuses to replace the other one too, before it deletes anything.

The name is the `type` in the other resource's module. Codegen refuses a type that the package doesn't have. It also refuses one that no input refers to, because deploy finds the resources by the references in the config. For example, a load balancer names its subnets and security groups, but not the VPC, which AWS derives from the subnets.

## Secrets

`secrets` says which values are secrets, if the blueprint doesn't mark them as sensitive:

```json
"secrets": { "MasterUserPassword": true, "password_expression": false }
```

Use `false` only if the value is never a secret, such as the expression that finds the password in a request. Codegen asks about names that look like a secret, but it can't recognise every secret, such as an environment variable. So read the inputs of each new resource, its key and its `outputs`, and add the others. Report each secret that isn't marked, because the blueprint needs a fix. Never put the value of a secret in decisions.

Deploy hides only a field that is a secret as a whole, or a [secret inside a Cloudflare object](#secrets-inside-a-cloudflare-object). For a provider with a package of its own, it also hides a secret inside an object, a list or a map, such as the variables in the `config` of a Fly.io Machine. If an update can change such a field, it needs `writeOnly`, so that a read can't put the secret into state. Codegen refuses any other object with a secret inside. Leave the secret out with [`omitFields`](#objects-with-a-member-that-the-resource-cant-manage), which also answers the question about it. If a service needs the secret for a part of the object, leave out that part. Write the resource by hand if it is useless without the secret, if the secret is its key, or if the secret is an optional map.

## JSON without a known shape

A blueprint gives an AWS input the type `json` in two cases. Some services accept any JSON there, such as the `hookDetails` of an ECS service. More often, the value has a shape that the blueprint doesn't describe, such as the `ShiftCoverages` of an on-call rotation. The AWS client drops a mistyped member of such a shape without an error, and the generated type can't warn about it.

So codegen asks about each of these inputs. If the service accepts any JSON, say in `documents` how you know that:

```json
"documents": {
  "deploymentConfiguration.lifecycleHooks[].hookDetails": "The ECS API reference says that it can be any JSON object."
}
```

Otherwise, leave it out with [`omitFields`](#objects-with-a-member-that-the-resource-cant-manage). Only a member of an object can be left out. If the resource needs the value, write the resource by hand, or have the shape added to the blueprint.

## JSON that a read returns in another form

IAM returns a policy URL-encoded, and `GetRole` also removes the white space between its tokens. Without a decision, each deploy would take that for a change. Codegen asks for `urlEncoded` if the blueprint says in a note that the read returns the field in this form. It can't recognise every such note, so you can also set it yourself:

```json
"fields": {
  "AssumeRolePolicyDocument": {
    "urlEncoded": "The blueprint's test T26 shows that GetRole returns the trust policy URL-encoded, without the white space between its tokens."
  }
}
```

The config takes the document as a string, which deploy sends unchanged. The read decodes the document. If it differs from the config only in the white space between tokens, deploy finds no change. It finds every other difference, such as another order of the members or white space inside a string.

Some services return the text unencoded, but with white space of their own. For example, `GetKeyPolicy` of KMS puts each member on a line. Set `reformatted` to the evidence, which has the same effect.

Use `"urlEncoded": false` if the note is about something else. Codegen accepts both only for a top-level AWS string that an update can change.

## Members that AWS fills in

AWS can return an object with more members than the create sent. If the blueprint has the value of such a member in `readWhenNeverSet`, codegen needs no decision. The read then leaves out the member if the config doesn't have it and AWS returns that value. Deploy still notices any other value, because someone must have set it. For example, CloudFront returns `{ "Quantity": 0 }` for an `AccessControlExposeHeaders` that the create didn't send.

Otherwise, the blueprint doesn't say what AWS returns. For example, RDS adds `ClientPasswordAuthType` to the `Auth` of a proxy. Without a decision, each deploy would take that for a change and update the resource again. Set `filledIn` to the evidence:

```json
"fields": {
  "Auth": {
    "filledIn": "The live test shows that DescribeDBProxies returns ClientPasswordAuthType for a proxy that was created without it."
  }
}
```

The read then leaves out the members that the config doesn't have. Deploy can't see it if someone sets one of them outside deploy, so say so in the docs. Codegen accepts `filledIn` only for a top-level object or list of AWS.

## Objects with a member that the resource can't manage

The create and the update get the same object, so codegen refuses an object with a member that one of the two calls doesn't accept or that the update can't change. The AWS client would drop such a member without an error, and Cloudflare can ignore it. An object with a member that the service never returns is refused too, because every deploy would update it. So is an object with a secret, because deploy protects only a field that is a secret as a whole.

Codegen also refuses an object with an optional member that can't be removed once it is set, because the service would keep it after the config removes it.

The refusal names the members to add to `omitFields`. The resource then refuses them in the config and leaves them out of reads. If a call requires the member, or the object has no other member, the refusal names the whole object. Codegen refuses an entry that the resource can manage or that a call requires.

An update sends the object without these members, so it might reset a value that was set outside deploy. Check what the service does, and document that the resource doesn't manage them.

If `omitFields` has a whole field, deploy never reads it, so nobody would notice that an update removed a value that someone else set. Codegen refuses the entry if the blueprint says that the update removes what a request leaves out. If the blueprint doesn't say, `omitEvidence` needs the evidence that the update keeps the value:

```json
"omitFields": ["DisplayContent"],
"omitEvidence": { "DisplayContent": "The update is a PATCH, which keeps what a request leaves out." }
```

If an AWS update removes the field, or might do so, use `sendBack` instead. Each update then reads the field and sends it back:

```json
"omitFields": ["environmentVariables"],
"sendBack": { "environmentVariables": "AWS documents that GetProject returns the name and the value of each variable." }
```

Give the evidence that the read returns the whole value. Some services return a mask in place of a secret, and the update would then replace the secret with the mask. A read can also leave the field out unless the request asks for it. Codegen sets an option such as `ShowFilterExpression` for `FilterExpression` by itself. Set any other option in [`sendValues`](#fixed-values-in-a-request). Codegen refuses a field that the read returns in another form than the update takes, such as with other names. The value never gets into the state, and deploy hides its text in the errors of the update. Document that a change that someone makes during the update can be lost.

An update can send a field inside a value that only the create sends, such as `description` at `metadata.description`, where the create sends the field `metadata`. Codegen refuses it, because the update might overwrite the rest of the value.

A call can take the members of an object at separate places, such as `SubnetIds` for the `SubnetIdentifier` of each subnet. Codegen sends each member to its place, and refuses a member that the call doesn't take. A Cloudflare call must take a list inside the object whole.

An update that takes the members one by one might keep the old value of a member that was removed from the config. Codegen then asks for `membersEvidence` in the decisions of the field. Record why the update removes or resets a member that the request leaves out. Codegen also asks for it if the update takes a list of values for the entries, such as `SubnetIds`, and the blueprint doesn't say that it removes the other entries. For a provider with a package of its own, it also asks if a `POST` takes a list or a map inside the field, or a `json` field, because such a call might add to the value. If the update keeps the old values, write the resource by hand.

Members that only the service sets need no decision. The config can't contain them, and a read leaves them out.

Cloudflare takes an entry of a list without its ID for a new entry. If the entries have an ID that the config can't give, such as the policies of an API token, an update could give every entry a new ID. Codegen refuses that list, unless each entry refers to another resource that identifies it.

## Settings that the config leaves out

Deploy compares only the settings that the config has, or that have a `default`. If someone sets another one outside deploy, the plan doesn't show it, and an update would remove it without a sign. So an update reads the resource first, and sends back each setting that:

- the config doesn't have,
- the last deploy didn't have either, and no interrupted one might have set, and
- the service returns with a value.

Codegen does this by itself for each update, unless the blueprint says `onOmittedFields: "kept"`. It never does it for a setting with a secret inside, with a part that the blueprint doesn't say the read returns, or with a part in `omitFields` that the update might take. The description of the resource then names the setting.

If the service refuses the update, the error names the settings that were sent back, and hides their values. Two decisions avoid a refusal that you can foresee:

```json
"exclusive": [["WorkerType", "MaxCapacity"]],
"fields": {
  "AllocatedCapacity": { "notSentBack": "AWS has deprecated it. MaxCapacity has the same meaning." }
}
```

`exclusive` has pairs that the service refuses together. The update leaves out the one that the config doesn't have. If the config has neither, and the service returns both, it sends only the first. If the config has just removed one of them, it sends neither, because the service can derive the other from it. `notSentBack` has the reason why an update can't send the setting back. Look for a setting that is deprecated, that repeats another one, that a read returns in an old state while a change waits, or that the service accepts only with some values of another one. If the blueprint has that condition in `acceptedWhen`, codegen checks it by itself.

The meaning of a setting can depend on another one. For example, the method of a health monitor depends on its type. Set `sentBackWith` to the path of that other setting. The update then leaves the value out if it changes the other setting, and the description of the resource says so:

```json
"fields": {
  "method": { "sentBackWith": "type" }
}
```

If the setting has a `default`, the plan compares it, and the update sends the default instead of what someone else has set. For a setting of Cloudflare that limits access, set `refuseLoss`. An update then fails if it would remove the setting, or an entry of its list, that the config never had. The error names the setting:

```json
"fields": {
  "require": { "default": [], "clear": [], "refuseLoss": true }
}
```

## Lists without an order

Some services return a list in an order of their own. For example, RDS returns the subnets of a subnet group in another order than the request had. Deploy compares lists in order, so each deploy would take that for a change. If the order has no meaning to the service, say in `unordered` how you know that:

```json
"unordered": {
  "Subnets": "A subnet group is a set of subnets. RDS returned them in the reverse order of their IDs, whatever order the request had."
}
```

Name a list inside an object as `VpcConfig.SubnetIds`. If the read has the same entries as the config, each the same number of times, deploy finds no change. Otherwise it compares the list as the service returned it. Each request still sends the list in the order of the config, and a new order in the config leads to an update.

Evidence that the service returns another order isn't enough, because the order can still have a meaning, such as a priority. Deploy would then no longer notice that someone else changed the order. Codegen accepts only an AWS input that a read returns and that an update can change. It refuses a list inside another list or a map.

## Secrets inside a Cloudflare object

An object such as `config` of an Access identity provider can contain a secret. Cloudflare doesn't return it, so the read takes it from the config if Cloudflare still has the object. This also works for a secret that [`secrets`](#secrets) marks. Document that deploy can't notice a secret that was changed outside deploy. If the object has one secret, only the secret is hidden in the output of deploy. Otherwise the whole object is hidden. A secret that the config gives as text is hidden in the output, but deploy writes it to the state. Use a credential of another resource to keep it out.

An update might keep a secret that the config no longer has, and deploy couldn't notice it. A PUT alone is no proof that it doesn't. If the secret is optional, codegen asks for `membersEvidence`, the evidence that the update removes what the object leaves out. It asks the same for the optional members of a `writeOnly` Cloudflare object. Without evidence, leave the secret out with `omitFields`.

Codegen also refuses an input object if a create or an update returns a secret in it that isn't an input, because the resource would lose the secret. Add the secret to `omitFields`, and say in the docs where else to get it.

Deploy has the value of a credential only in the deploy that issues it. An update without the value could remove the secret, so it fails and asks for a new value.

Codegen refuses a secret in an entry of a list, because the read can't tell which entry of the config it belongs to.

## Waits

This applies to every provider except Cloudflare.

Many calls return before the service has finished. If the blueprint gives the state to poll, deploy waits in these places:

- A read waits while the state is a value such as `CREATING`. Deploy reads a new resource after it has recorded it, so a slow create can't leave a resource that deploy doesn't know. The read fails in a state such as `CREATE_FAILED`.
- An update makes its call, and then waits until the state settles. It fails in a state such as `UPDATE_FAILED`, and the next deploy makes the update again.
- A delete waits until the resource can no longer be read.

The state can be inside an object, such as `State.Code` of a load balancer. Name it that way in `waitStates` and `deletedStates`.

If the blueprint waits after a delete for a state such as `INACTIVE` or `unused`, codegen asks for `deletedStates`, because a resource that still exists can have that state too. Name a value that only a deleted resource has. For example, a target that isn't registered has the `TargetHealth.Reason` `Target.NotRegistered`, but a registered one can also be `unused`. In the same way, `OutOfService` of `DescribeInstanceHealth` can mean that a registered instance fails its health check, so it is a wrong answer for an instance of a Classic Load Balancer.

Codegen leaves out a state that another resource or a person has to end, such as `PENDING_ACCEPTANCE`. It takes a state such as `FAILED` for a failure of the create or the update, even if the blueprint only lists the value. Check the `changing` and `failed` lists in the generated code, and set `waitStates` if they are wrong.

If the blueprint doesn't say how to poll a create, but the read can return a state such as `CREATING`, codegen asks for `waitStates`. For a provider other than AWS, it doesn't guess from names. It asks about every state field that the blueprint doesn't explain, and then for `failedStates` if other values are left. All remaining values count as finished. An update without this fact waits as the create does. If the create has no such fact either, and the read can return a state such as `UPDATING`, codegen asks for `waitStates` too.

If the blueprint doesn't say how to poll a delete, but a state such as `DELETING` or a note shows that the service deletes the resource later, codegen asks for `waitForDelete`. Use `false` only if the resource is gone when the call returns, or if deploy shouldn't wait, such as for a deletion that is scheduled for a later day.

## Tags of AWS resources

Most AWS services change tags with separate calls, such as `TagResource` and `UntagResource`, which are often in another blueprint of the service. Codegen finds these calls from the blueprint's `updatedBy` and `subResource`. The config takes the tags as an object with a value for each key, whatever form the service uses.

An update removes the tags that aren't in the config, then adds the new and changed ones. Tags that start with `aws:` are left out of reads and never removed, because only AWS can set them.

If the blueprint doesn't say that an update of the other fields keeps the tags, deploy reads the tags after each update and makes them match the config again. The resource is without its tags until then, which matters if an IAM policy checks them. Codegen makes the tags required in the config, which can be `{}`. Deploy then manages all of them, and each update removes tags that someone else added. The plan might not mention those tags, because a drift check shows them only if no other field changes in the same deploy. Codegen says so in the docs of the field. With `"tags": false` codegen refuses such an update, because it could remove tags that deploy doesn't know.

Codegen asks for a decision if the blueprint doesn't say how to find the resource's tags:

- `"tags": { "resource": "Arn" }` names the field whose value the tag calls take. Choose the ARN or ID of the resource itself. The ARN of something else, such as its role, would change the tags of that instead.
- `"tags": { "arn": "…", "arnEvidence": "…" }` builds the ARN that the tag calls take, if the read doesn't return it. See [below](#an-arn-that-no-read-returns).
- `"tags": { "resourceType": "customer-gateway" }` is the type that EC2 needs for tags on create, if it isn't the name of the blueprint.
- `"tags": false` leaves out the tags. Use it if the tags can't be read, changed or set on create, and document that the resource doesn't manage them.

Some tag calls take the name of the resource and also its ARN, as those of Lightsail do. Codegen sends both if the blueprint says that the read returns them, and if the name is the whole key. Otherwise the name could be that of a parent, such as the load balancer of a certificate.

If you remove `"tags": false` from a resource that is already released, people can have set tags on it outside deploy. With `tags.arn`, or with calls that take a name and an ARN, deploy leaves these tags alone until the config has tags, and the docs of the field say so. In every other case, a config without tags means no tags, so the next deploy removes them. Say that in the resource's page in `docs/providers` and in the changeset. Name the permissions of the tag calls there too, because the next deploy of every such resource needs them.

### An ARN that no read returns

Many services take an ARN in their tag calls, but never return it. For example, `GetJob` of Glue returns only the name of the job. Give the form of the ARN, and say where AWS documents it:

```json
"tags": {
  "arn": "arn:{partition}:glue:{region}:{account}:job/{Name}",
  "arnEvidence": "The Service Authorization Reference of AWS Glue lists it for a job, and for the actions TagResource and UntagResource."
}
```

Deploy fills in the partition, the region and the account of its own run, and the key of the resource. A wrong ARN could change the tags of another resource, so look up the form in AWS's documentation, such as the [Service Authorization Reference](https://docs.aws.amazon.com/service-authorization/latest/reference/reference_policies_actions-resources-contextkeys.html). Don't derive it from the ARN of a similar resource. The form must hold for every config that the resource accepts. For example, an Application Insights application can monitor a resource group or the whole account, and the documented ARN is only that of the first. Use `"tags": false` if AWS doesn't document the form, or if its documents disagree.

Codegen refuses an ARN

- with a fixed partition, region or account. The region can be empty for a service without regions, but the account can't, because deploy couldn't tell whose resource it is.
- that lacks a field of the key. For example, the ARN of a Glue database has no `CatalogId`, so it could be a database in another catalog.
- that differs from the one in the blueprint, or that the blueprint gives for another resource. Report it if the blueprint is wrong.
- if the read returns the ARN.

A name such as `a/b` could make the ARN that of another resource. So deploy refuses a name with characters other than letters, digits and `. _ - @ + =` and commas, before it creates the resource. Say that in the resource's page if the service allows more. Deploy then also refuses a resource with such a name that it created before.

## Blood resources

Add `"blood": true` to the decisions of a Cloudflare resource, and run `generate` as before. It writes these files, which need no Node.js:

| File in `blood/packages`                        | Contents                                                         |
| ----------------------------------------------- | ---------------------------------------------------------------- |
| `notation/cloudflare/<service>/<module>.blood`  | The function that declares the resource, its options and outputs |
| `notation/cloudflare/resources/<module>.blood`  | The operations that deploy calls                                 |
| `notation/cloudflare/resources/generated.blood` | The list that finds a generated resource by its type             |
| `blueprints/`                                   | An SDK with only the calls that the generated resources make     |

If the module name ends in `_test` or `_tests`, the file name also gets `_resource`, because `blood build` leaves out files of tests. The names in the code stay the same.

Every generated Blood resource shares the SDK, so `generate` updates all these files, whichever decisions file you give it. It never overwrites a hand-written file. `notation/cloudflare/blueprints.blood` is hand-written. It sends the SDK's requests, repeats the ones that Cloudflare limits, and turns the SDK's errors into the errors of deploy.

If the blueprint lists an error of a call with the kind `retry`, the operation makes the call again after 10 seconds, up to 30 times in total, as the TypeScript resource does. A create that may already have made the resource isn't made again. Its outcome is unknown, so the deploy stops and asks for a check. HTTP 429 and the other temporary errors that `client.blood` knows are repeated there instead.

Deploy also uses the Blood operations for resources that a TypeScript app declares, so both must act the same. An option has the name of its field in the blueprint, or the `name` that you chose. An `external` field takes a `notation.Reference`, which is an output or an ID.

A list, a map or an object in the blueprint becomes a `Vec`, a `Map<str, …>` or a struct. An object becomes an enum if one of its members decides which of the others go with it. For example, the `action` of an AI Gateway policy has `type`, so its variants are `NoLimit`, `Block` and `Limit`, and only `Limit` has an `amount`. A value inside them without a fixed type is a `std.json.Value`. If such a field is `external`, each ID inside it is a `notation.Reference` too.

These values can contain outputs that deploy knows only later. The operations check each value with `notation/cloudflare/nested.blood`, which is hand-written, and refuse one of another type before they call Cloudflare.

The generator stops with the reason if it can't write a resource in Blood. It can't write these yet:

- A secret inside another value
- AWS resources, because the Blood SDK has only Cloudflare calls
- `deletionRefused`
- `blocksDeleteOf`
- `rejectClear`
- A key that the provider doesn't assign, a key inside another value, and `outputs`
- `null` as a `default` or `clear`
- An input that can have any JSON value, outside a list, a map or an object
- An object with a member that an update can't send or a read doesn't return
- A reference that isn't text
- A resource with several update calls
- A member of an object whose name can't be a name in Blood, such as `600`
- `writeOnly` for a field that isn't sensitive
- An update that reads show late
- A resource that a read finds in a list
- Enum values that aren't names in Blood, such as `1.0` and `<=`, and values that differ only in case
- A `pattern` for a reference or a secret, or one with syntax that might mean something else in Blood, such as `\s` or a named group

For a resource marked `untested`, the Blood engine refuses every replacement, as the TypeScript engine does.

`blood/test/generated.test.ts` compiles what the generator writes for every decisions file, and every blueprint in the coverage scan, that it accepts. A test runs only the TypeScript resource against the real API. Check a new Blood resource once yourself: create it, change it, read it and delete it.

Run `blood check blood/packages` and `blood test blood/packages` after you add a resource. Document it in `blood/docs/providers/cloudflare`.

## Ownership and changes

Generation requires a direct read and delete by the full key. A read can also [find the key in a list](#reads-that-find-the-resource-in-a-list). When a call has no recorded missing-resource error, only an unmatched HTTP 404 counts as missing. Other errors propagate.

- For an assigned key, create must return the key it alone supplies. Codegen puts that field last, even when the blueprint lists it first. A missing key stops deployment. Check for an unrecorded instance before retrying.
- A create can answer with a list of resources, such as `TrustStores` of `CreateTrustStore`. Create fails unless the list has exactly one entry, because deploy would lose the others. The error has the keys of the entries, unless they are secret. Codegen asks for `newKeyEvidence` that each request makes exactly one new resource, and that the answer lists only that resource. For example, `AuthorizeSecurityGroupIngress` fails this if the config can contain two address ranges, because it makes a rule for each. A Cloudflare create fails this if it answers with the whole list that it added to, as the create of a content scan payload does.
- For a user-chosen key, create reads the key first and refuses an existing resource. With `requireCreateResult: true`, an interrupted attempt cannot grant ownership based on a later read. If destroy cannot confirm ownership, check who created the resource and remove only your own instance.
- Some services give a resource an ID that their calls don't take. For example, an IAM user has a `UserId`, but `GetUser` and `DeleteUser` take the `UserName`. Set `key` to the fields that the calls take. Codegen accepts only fields that the blueprint records as unique and that the config sets.
- With `key`, a create must not return or change an existing resource with the same name. If the blueprint doesn't say what the create does, set `newKeyEvidence` to the evidence that it always fails for a name that is taken. If it doesn't always fail, `acceptCreateRace` allows the create, as below.
- With `key`, deploy knows the resource only by its name. If someone renames the resource outside deploy, deploy no longer finds it and creates a new one. Codegen says so in the docs comment of the class if the blueprint records that the name can change. Say it in the resource's page in `docs/providers` too. If someone deletes the resource and creates another with the same name, deploy takes the new one for its own, as with any user-chosen key.
- With `key`, `readCall` can also choose the call that lists the resources, if the call that reads one takes only the ID.
- Check the create notes for duplicate handling. If a duplicate might return an existing ID, stop until the ownership question is settled. Record the source of the answer in `newKeyEvidence`. This cannot override known adoption. The exception is a create that returns an existing resource only for a repeated token. Set `replayToken`, and use `newKeyEvidence` for the evidence that a create with a new token never returns an existing resource.
- The name of a create such as `AllocateAddress` or `AssociateAddress` doesn't say whether it makes a new resource. If the service assigns the key, codegen asks for `newKeyEvidence` that the create always makes a new resource and changes no other one. `AssociateAddress` fails this, because it can move an address from another instance. Codegen refuses names such as `Put` and `Update`.
- Some creates overwrite or return an existing resource, such as `PutRolePolicy`. Codegen refuses them unless the decisions set `acceptCreateRace`. Set it too if the blueprint doesn't say what a repeated create does, and the provider's docs say that it overwrites or returns the resource. Create then reads the key first and refuses an existing resource, as for any user-chosen key. The read and the create are separate calls, so deploy overwrites or takes over a resource that someone else creates between them. Codegen says so in the docs comment of the class. Say it in the resource's page in `docs/providers` too.
- If the service assigns the key of an AWS resource, create can't read the key first. With `acceptCreateRace`, it looks for a resource with the same unique name instead, or with the same values of the other fields that the blueprint lists as a unique lookup. For example, `CreateActivity` returns the activity that has the same name. Create goes through the pages of a list, and refuses an existing resource. It uses the read call if that can list every resource with these values, and otherwise the first of the blueprint's list calls that can. If neither can, but the read also finds a resource by its name in place of the key, as `DescribeClusters` does, say so in `readByNameEvidence`. A name that the read can't find must be one that no resource has, or the create could take one over. Codegen refuses the blueprint if no call can, if it has several unique lookups, or if one of the values is sensitive, because errors contain the values. The evidence is then about the name, not the key. Two resources of the same app with the same name could both pass the search, so give each its own name. If a deploy is interrupted during the create, the next one refuses the resource that it finds. Check who created it, and delete it if it is yours.
- If the config can leave out a part of a unique lookup, such as the port of a listener, a resource with any value of that part counts as existing. Set `required` to true if the config can leave out all of them.
- `acceptCreateRace.createEvidence` says why the create affects only the resource with the same key. For example, `AssociateManagedLoginBranding` moves an app client from its previous style, and the association with that style has another key. Write such a resource by hand.
- `acceptCreateRace.readEvidence` says why the read finds an existing resource for every form of the key that the create accepts. For example, `PutMailboxPermissions` accepts an email address, but `ListMailboxPermissions` returns an ID. A read for the email address finds no permissions, and the create then overwrites them. In such a case, set a `pattern` that allows only the form that the read returns. Check also that no request option hides a resource, such as `IncludeManagedResources`, and that `deletedStates` has no state of a resource that still exists.
- Codegen refuses `acceptCreateRace` for a key that the service assigns without a unique lookup, a key that contains only an account or zone, a user-chosen key if the blueprint has a unique lookup that isn't the whole key, a create that is also the delete, and a blueprint with `conflicts` in its identity or `onCreateIfExists`. It can't recognise every setting of a whole account, such as one with the key `Feature`. If the create has a condition that refuses an existing resource, such as `ExpectedRevisionId` of `PutResourcePolicy`, write the resource by hand and send the condition. Write a setting of the whole account by hand too, because a delete would reset it for the whole account. Also write a resource by hand if it always exists, such as a default policy, because the create would always refuse it.
- Without an update that changes inputs, fields are immutable. A change requires replacement, subject to loss protection and the checking level. Reads omit immutable non-key inputs to prevent a destructive response to drift.

## Live examples

Export a function from `test/resources/<module>.example.ts`. The shared test evaluates it inside the resource graph on each deploy. Keep IDs stable and give each remote name the run prefix. For example, a flag needs an app.

```ts
import { FlagshipApp } from "src/resources/flagship";

export function example(prefix: string) {
  const app = new FlagshipApp("app", { config: { AppName: prefix } });
  const config = {
    Key: prefix,
    Enabled: true,
    Variations: { on: true, off: false },
    DefaultVariation: "off",
  };
  return {
    dependencies: { app },
    config,
    changed: { ...config, Enabled: false },
  };
}
```

For a resource that accepts an ID in config, pass an output reference such as `app.outputRef("AppId")`. The test deploys and destroys the whole graph. Each prerequisite needs a read by key. The subject must have no `find`. A resource without an update needs a change that can safely replace the test instance. If it refuses to be replaced, set `refusesReplace` to part of its error. The test then checks that deploy refuses `changed` and keeps the resource. If a read can miss a new resource for a while, even after another read found it, set `createLag` to that number of seconds. The test then waits before it deploys again.

Supply `drift` to exercise repair. Set `recreate: false` if deleting the subject outside deploy is unsafe. Set `keptOnDelete: true` if a delete leaves the subject as it is, such as a setting that always exists. The test file then has to put the old value back. List unreadable mutable inputs by public name in `writeOnly`. The test waits up to 75 seconds for each create, update and delete, and for changes to appear in a read. Set `timeout` to another number of seconds for a slow resource. If the change replaces a resource whose loss needs approval, set `approveLoss: true`. If cleanup fails, inspect the reported state directory before retrying.

## Measure coverage

Run `node packages/codegen/src/coverage.ts` to try the unimplemented Cloudflare blueprints and the installed SNS and Scheduler packages without making provider calls. Each row reports generation or the first blocker. CRUD marks a single call per operation. The sample decisions choose external references, require fields with no clear rule and omit selected optional request arguments. Review names, defaults, loss and permissions before implementing any resource. The scan measures generation alone.

## When to write by hand

Keep creates with several required calls, discovery by anything except the key, queued writes and custom value conversions hand-written.

For a custom resource, `node packages/codegen/src/cli.ts <installed-blueprint.json>` writes a draft if the module does not exist. To take over a generated module, remove its JSON and generated headers from the module and live test. Record the checking level in the module. The generator refuses to overwrite a hand-written file.
