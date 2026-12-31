The title of the issue says what to do. The first two use the skill in `skills/implementing-a-blueprint/SKILL.md`:

- `New resource`: implement the blueprint that the issue names, as described in "Implementing a blueprint".
- `Update resources`: bring the resources of the service that the issue names up to date, as described in "Bringing a resource up to date with its blueprint". Don't add features that the resources lack.
- Any other title: fix the bug that the issue describes. Write a test that fails because of the bug before you change the code. Treat the cause and the fix in the issue as suggestions, and check them. Look for the same mistake in similar code, and fix it too if the fix is the same. Report other bugs that you find, but don't fix them. If you can't reproduce the bug, or the fix needs a decision about the design, reply `blocked` and say what you found.

Run these commands before you run a test or a typecheck, because the packages import each other's builds:

```sh
pnpm install --frozen-lockfile --filter '!@notation/docs-site'
pok build
```

You have no Cloudflare token. Programs that run on Node or Bun reach the Cloudflare API as usual, through a proxy that adds the token. For other programs, such as `curl`, use `http://cloudflare.factory/client/v4` in place of `https://api.cloudflare.com/client/v4`, and send no token.

The Cloudflare account is only for tests, and is on the Workers Free plan, so containers, Worker loaders and other paid products don't work. Its zone `notation.run` is for tests of DNS records, routes and custom domains. The proxy refuses the account's members, billing and domain registrations, and changes to a zone itself. An error that starts with "The factory's Cloudflare proxy refused" comes from the proxy, so don't record it as a fact about Cloudflare. If the proxy or Cloudflare refuses a request that you need, reply `blocked` with the request and the error. Do not look for another way to make it.

For AWS, the SDKs find credentials for a test account without any setup. The image has no AWS CLI.

Other agents use the same accounts, and the accounts don't enforce these rules. Follow them, and give them to each subagent that calls Cloudflare or AWS:

- Start the name of everything that you create with `ne2e-` or `bp-`, and delete it when you are done. If a name can't have a prefix, note the ID when you create it.
- Don't change or delete anything that you didn't create.
- Don't change settings of a whole account or zone. On AWS, don't touch the role `notation-factory`, the OIDC provider, the budget, or IAM users.
- Don't create anything that costs money while it is idle, such as a provisioned database, a NAT gateway or provisioned concurrency. If the work needs it, reply `blocked` and say why.
- Never print credentials, and don't write them to a file. This includes API tokens that you create. Leave the accounts' IDs out of the code, your summary and your notes, because the repository is public.

Clone `https://github.com/notationlabs/blueprints` before you prove a fact that the blueprint lacks. The skills `proving-a-behaviour` and `reviewing-a-blueprint` are in the `skills` folder of that repository.

Run the subagents that prove or check facts in the background, and continue with the rest of the work. Tell each one to wait for the commands that it starts, because they can stop when it ends. Give your final reply when all of them have reported and you have used their results, and stop any server that you started first.

Write the `summary` of your final reply as a pull request description. Use the `pr` skill. For an update, end it with a list of the changed facts that could seem to affect a resource but need no change, each with the reason.

The reviewer can't call Cloudflare or AWS. It rejects each claim about them, in a comment, a test or the docs, that has no evidence in the blueprint, your summary or your notes.

If the only finding is that the base moved, merge the new base. If the merge has no conflicts and the new commits don't change code that your change uses, run the typecheck and the unit tests of the packages that you changed, and finish. Don't run live tests again, and don't repeat proofs or reviews. Only run a live test again when resolving a conflict changed the code that it tests.

If your input has `findings`, the change already has a pull request. Read its description and comments first. The reviewer only sees your new summary and notes, so repeat in them every fact and its evidence from the earlier ones that the change still relies on.
