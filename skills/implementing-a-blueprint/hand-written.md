# Hand-written resources

Use this guide when a resource needs logic that decisions cannot express. Start with `node packages/codegen/src/cli.ts <installed-blueprint.json>` for a draft or write the module by hand. Resolve every TODO. Register the shared example with `testLifecycle(Resource, runPrefix, example)`. Follow the issue's checking level.

## Values the provider rewrites

A provider can store a hostname in lowercase. If the config keeps mixed case, every deploy can plan another change. Convert the config to the documented stored form in `deriveParams`, as `DNSRecord` does. Refuse values that the provider would misinterpret. Use the example's unchanged deploy to catch a repeated update.

Use only known rules. If the stored form is uncertain, restrict the input to a safe subset and report the gap. Never send unusual values just to learn how the provider stores them.

## Resources that follow another resource

Deploy updates a resource when its own params change. To follow a change to a dependency, expose an output that changes with it. Take that output as a param of the dependent resource. For example, `Workflow` follows the `VersionId` of `WorkerScript`.

Return `deps.script.outputRef("VersionId")` from `deriveParams`. Reading `deps.script.output` while the script is being replaced can make every derived param unknown at plan time. In `rejectChange`, check `isUnknownAfterApply` before comparing values.

## Calls the provider queues

Some providers accept a write before applying it. Use the blueprint's completion signal and lag information. Leave out an unsafe operation if you cannot tell when it finishes. Report the gap without measuring lag.

Send the write once. Throw `ResourceOperationPendingError` with a callback context that records the queued write. When the next attempt receives that context, poll by reading. Preserve the context across retryable read failures. A plain `mapToStandardError` loses it and can cause a second write. See `VectorizeMetadataIndex`. Where the level calls for unit tests, simulate an interruption while waiting and a lost create reply.

## Error mappers

Throw the result of the provider's mapper. Choose it according to how far the operation got.

| Call                                | Mapper                     | What deploy does                                                                |
| ----------------------------------- | -------------------------- | ------------------------------------------------------------------------------- |
| Ordinary read, update or delete     | `mapToStandardError`       | Retries a pending operation. Other errors propagate                             |
| Call that creates the resource      | `mapToStandardCreateError` | Tries to recover an unknown outcome. An already-exists error can cause takeover |
| Later call after creation succeeded | `mapToCreatedError`        | Recovers the created resource and reconciles its config                         |

Use `matchError` with the client method. It checks the message too, so keep the full provider message in a fake. Pass an existing match to the mapper. For example, deleting an absent log group has already succeeded.

```ts
try {
  await logs.deleteLogGroup(key);
} catch (error) {
  const known = matchError(error, logs.deleteLogGroup);
  if (known?.kind === "not found") return;
  throw mapToStandardError(error, { known });
}
```

Keep the provider's message. Deploy prints the call details. Add guidance when the user needs to resolve a conflict, as `R2Bucket` does.

## Reads that fail the schema

Deploy validates each returned field. A new provider value can fail a strict enum validator. Deploy warns and compares mutable fields with the config so it can restore the requested value. It skips invalid fields that could force replacement. Keep the schema strict.

A valid but different immutable value can still trigger replacement on drift. Omit immutable non-key inputs from reads where that would endanger data or traffic. Document which drift deploy cannot detect.

## Protect live resources

Use `rejectReplace` for a change that must never replace the resource, such as moving accounts. Use `rejectChange` for loss protection that the user may override. Describe the loss in `deletes`. See `R2Bucket`.

Deploy can take over the result of `find` or a `ResourceAlreadyExistsError`. Destroy could then delete another user's resource. Leave out `find`, read a user-chosen key before creating it, and throw a plain error on conflict. Set `requireCreateResult: true` for named resources that must also refuse takeover after an interruption. A read before the create can't prevent a concurrent upsert. Use an upsert only if it affects just the resource with the same key, and if the read finds that resource for every form of the key, such as a name or an ARN. Say in the docs that deploy overwrites or takes over a resource that someone else creates between the read and the create. Refuse the write if ownership is otherwise uncertain. Exercise ownership logic with a whole deploy against a fake API, as in `workers-route-deploy.test.ts`. Calling `create` directly misses the engine's lookup.

Treat live accounts as shared with production. Use prefixed names, record IDs and clean up only what this run created, even after failure. Verify absence by ID. Never run billed tests or publish credentials, account IDs or other resource names.
