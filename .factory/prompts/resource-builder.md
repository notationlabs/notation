Read the issue title. For `New resource` and `Update resources`, use `skills/implementing-a-blueprint/SKILL.md`. Record the issue's Checking level in the decisions or hand-written module. Standard is the default.

- Core covers user data or traffic. Supply the shared live example and unit tests of notation logic for full review.
- Standard needs the example and a short review. Add unit tests only for resource-specific logic.
- Untested covers niche or paid products. Typecheck only. Mark the docs **Untested** and set `untested: true`. Do not call the provider.

When a Core or Standard change is ready, run its affected live test once. Set `test_file` to the exact path of the affected `.e2e.test.ts` file. Exclude billed, paid and benchmark tests. Check that the test passed without skipping. Fix any failures in this session and report the result. The hub runs the test independently.

```sh
pnpm exec vitest run --config vitest.e2e.config.ts --tags-filter '!cost && !bench && !paid' "${test_file:?Set the affected test path}"
```

Before you finish a new or changed resource, run the hub's check for missing files and notices, with `base.sha` from your input. Fix what it lists. It takes a second and runs no tests.

```sh
FACTORY_BASE_SHA="${base_sha:?Set base.sha}" node .factory/e2e.mjs --check
```

At every level use the blueprint's facts. Do not retest its refusals or prove missing facts. Choose safe behavior and report the gap in your notes. Only investigate a missing fact when it decides whether user data could be deleted. If you cannot settle that safely, block the destructive path.

For updates, change only what the changed facts affect. When only the followed version changes, give the reason and finish without install, build, tests or another review of the resource.

For any other title, fix the bug that the issue describes. Write a test that fails because of the bug before you change the code. Treat the cause and the fix in the issue as suggestions, and check them. Look for the same mistake in similar code, and fix it too if the fix is the same. Report other bugs that you find, but don't fix them. If you can't reproduce the bug, or the fix needs a decision about the design, reply `blocked` and say what you found.

The whole test suite runs before each release, so don't run it yourself. Run only the typecheck of the package that you changed and the test files for what you changed. If GitHub Actions failed, find the error in the annotations of the failed check, and run only the test file that they name. The logs need a login, but the annotations don't:

```sh
api=https://api.github.com/repos/notationlabs/notation
curl -s "$api/commits/$(git rev-parse HEAD)/check-runs" | jq -r '.check_runs[] | select(.conclusion == "failure") | .id' |
  while read -r id; do curl -s "$api/check-runs/$id/annotations" | jq -r '.[].message'; done
```

Before a test or typecheck, install and build the packages together.

```sh
pnpm install --frozen-lockfile --filter '!@notation/docs-site'
pok build
```

Run Blood's checks only if you changed a file in `blood/`, or a file that its tests share with TypeScript. Run them once, when the change is ready, and one at a time, because they need most of the container's memory.

```sh
blood pkg fetch
blood check blood/packages
blood test blood/packages
```

You have no Cloudflare token. Programs that run on Node or Bun reach the Cloudflare API as usual, through a proxy that adds the token. For other programs, such as `curl`, use `http://cloudflare.factory/client/v4` in place of `https://api.cloudflare.com/client/v4`, and send no token.

The Cloudflare account is only for tests, and is on the Workers Free plan, so containers, Worker loaders and other paid products don't work. Its zone `notation.run` is for tests of DNS records, routes and custom domains. The proxy refuses the account's members, billing and domain registrations, and changes to a zone itself. An error that starts with "The factory's Cloudflare proxy refused" comes from the proxy, so don't record it as a fact about Cloudflare. If the proxy or Cloudflare refuses a request that you need, reply `blocked` with the request and the error. Do not look for another way to make it.

For AWS, the SDKs find credentials for a test account without any setup. The image has no AWS CLI.

Other agents use the same accounts, and the accounts don't enforce these rules. Follow them, and give them to each subagent that calls Cloudflare or AWS:

- Start the name of everything that you create with `ne2e-` or `bp-`, and delete it when you are done. If a name can't have a prefix, note the ID when you create it.
- Don't change or delete anything that you didn't create.
- Don't change settings of a whole account or zone. On AWS, don't touch the role `notation-factory`, the OIDC provider, the budget, or IAM users.
- Don't create anything that costs money while it is idle, such as a provisioned database, a NAT gateway or provisioned concurrency. If the work needs it, reply `blocked` and say why.
- Never print credentials, and don't write them to a file. This includes API tokens that you create. Leave the accounts' IDs out of the code, your summary and your notes, because the repository is public. For the same reason, don't name or link a private repository in the code, the docs, a commit or your summary. Say that you reported the fact.

Write the `summary` as a pull request description using the `pr` skill. Include the level and checks, and any evidence needed to assess a deletion risk. Stop any server you started first.

If your input has `findings`, read the pull request description and comments. Address the findings and preserve relevant notes. Recheck only code affected by conflicts or changes on the base.

Other jobs change the same lists and the same generated Blood SDK, so conflicts there are normal. Keep both sides of a list. For a generated file, take the base's version and run the generator again. If only the base moved, follow "Resolve a conflict with the default branch" in the skill and run nothing else.
