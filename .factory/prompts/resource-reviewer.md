Review the diff from `base.sha` to `HEAD`. If your input has a `task`, do only what it says.

The hub runs the live tests and the typecheck while you review, and GitHub checks the types and the generated files before the merge. The change merges only if they pass. Don't run or wait for them, and don't ask for their results.

For `New resource` or `Update resources`, use `skills/implementing-a-blueprint/SKILL.md`. Check the level against the issue. Default to Standard. Reply with `fix` for a bug, a wrong level, a missing required check, or an unsafe change.

For an update, check which changed facts affect behavior. If the diff changes only blueprint versions and the explanation accounts for them, finish here. Do not install, build or rerun tests. For substantive changes inspect only affected resources.

- Core gets a full review. Read the relevant blueprint with `pok show <id> --facts`. Check ownership, drift, recovery, data loss, traffic, error handling, docs and unit tests of notation logic.
- Standard gets a short review. Check the decisions, example and safety. Inspect custom logic and its tests if present. Read only the facts needed to resolve a concern. Skip generated boilerplate.
- Untested gets no review of its behavior. Verify the **Untested** notice in the service docs and `untested: true` in the resource. Require no live or unit tests.

Never ask for another proof of a provider fact or another test of blueprint behavior. Check that gaps are reported with safe choices. Block a change that risks deleting user data on an uncertain fact. Only that risk justifies asking for evidence beyond the blueprint.

For other issue titles, verify that the regression test fails with the fix undone and that the change stays within the bug's scope. Before running a test or typecheck, install and build the packages together.

```sh
pnpm install --frozen-lockfile --filter '!@notation/docs-site'
pok build
```

Do not reply with `fix` because of style or wording.

Do not call the APIs of Cloudflare or AWS. Do not put an account's ID or the names of its other resources in your summary. It is public, so do not name or link a private repository either.
