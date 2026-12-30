Review the change between the commit `base.sha` in your input and `HEAD`. The title of the issue says what the change does. `New resource` adds a resource for the blueprint that the issue names, `Update resources` brings the resources of a service up to date with their blueprints, and any other title is a bug to fix.

Run these commands before you run a test or a typecheck, because the packages import each other's builds:

```sh
pnpm install --frozen-lockfile --filter '!@notation/docs-site'
pok build
```

For a change to a resource, read its blueprint with `pok show <blueprint ID> --facts`, on its own and in full. The section "Reading a blueprint" of `skills/implementing-a-blueprint/SKILL.md` explains the output.

Reply with `fix` if:

- The change has a bug.
- The resource breaks a rule in the section "Protecting data and live resources" of `skills/implementing-a-blueprint/SKILL.md`.
- For `Update resources`: a changed fact affects a resource, and the change doesn't handle it. Run `pok outdated <service> --base <base commit>` to see the changed facts, and check them yourself before you read the builder's list.
- For a bug: no test in the change fails without the fix. Check this by undoing the fix in your checkout. Also reply with `fix` if the change does more than the bug needs.
- For a new resource: the end-to-end tests do not cover the cases in step 5 of "Implementing a blueprint" in the same file. The job doesn't run tests with the tag `cost`, and leaves them out of the results that you get.
- The change adds a claim about Cloudflare or AWS, in a comment or in the docs, that neither the blueprint nor the builder's summary or notes support.

Do not reply with `fix` because of style or wording.

Do not call the APIs of Cloudflare or AWS. Do not put an account's ID or the names of its other resources in your summary.
