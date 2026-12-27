# Recovery

The engine needs evidence about an in-flight operation before repeating it. The provider key, original request, dependency set and last completed read answer different parts of that question.

## Create

`create.blood` records the intended parameters with `lastOperation: "creating"` before the create call. If the reply is lost, the engine can look up a known key or use the provider's `find` operation to recover a generated key.

| Evidence | Next step |
| --- | --- |
| The provider confirms absence | A new create can be attempted within the retry limit. |
| A matching instance exists | Read it and compare the observation with the desired parameters. |
| The lookup itself failed | Stop. A failed lookup does not establish absence. |
| The provider returned a key but later validation failed | Keep the key so the next run can inspect the resource. |

Providers for globally named resources may need an existence check before the first write. In particular, an Artifacts repository found before the POST belongs to someone else. Treating that as a recoverable lost reply would let a later destroy delete its history.

## Update and read

A pending update records the fields being changed and the new dependencies. The cloud may still be using the previous values. Retain both sets of dependencies until the result is known. The next write must also reconsider credentials on those paths.

After a successful mutation, `needsRead` can remain true. `finish_read` completes the observation. For a resource that becomes visible asynchronously, an immediate missing read may be temporary. The provider's read policy controls retries.

## Replacement and removal

Create-first leaves the old instance in `retired` while consumers migrate. Cleanup checks keys so it cannot delete an instance that became current again. Delete-first checks blockers and loss protection before deleting the old instance.

An orphan whose provider cannot be loaded keeps its dependency chain alive. Reinstall the recorded provider and rerun the command. The sweep records successful removals and saves the survivors for either engine's next attempt.
