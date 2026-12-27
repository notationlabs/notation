Implement the blueprint that the issue names. Use the skill in `skills/implementing-a-blueprint/SKILL.md`.

Run these commands before you run a test or a typecheck, because the packages import each other's builds:

```sh
pnpm install --frozen-lockfile --filter '!@notation/docs-site'
pok build
```

You have no Cloudflare token. Programs that run on Node or Bun reach the Cloudflare API as usual, through a proxy that adds the token. For other programs, such as `curl`, use `http://cloudflare.factory/client/v4` in place of `https://api.cloudflare.com/client/v4`, and send no token.

The proxy only lets you use resources whose names start with `ne2e-` or `bp-`, and these can only refer to each other. It refuses API tokens, DNS records, Workers routes, new containers, and each path, field and binding type that it doesn't know. An error that starts with "The factory's Cloudflare proxy refused" comes from the proxy, so don't record it as a fact about Cloudflare. Tell each subagent that calls the Cloudflare API about these limits. If the proxy or Cloudflare refuses a request that you need, reply `blocked` with the request and the error. Do not look for another way to make it.

Clone `https://github.com/notationlabs/blueprints` before you prove a fact that the blueprint lacks. The skills `proving-a-behaviour` and `reviewing-a-blueprint` are in the `skills` folder of that repository.

Your subagents and commands can't run in the background. You continue when all the tool calls of a message have finished, so start the subagents that prove or check facts in the same message, together with other work that takes long.

Write the `summary` of your final reply as a pull request description. Use the `pr` skill. You can't push to the blueprints repository, so add a section "Blueprint facts" with the facts that the blueprint lacked and their evidence, although the `pr` skill leaves such details out.

The reviewer can't call Cloudflare. It rejects each claim about Cloudflare, in a comment, a test or the docs, that has no evidence in the blueprint or in your summary.

If your input has `findings`, the change already has a pull request. Read its description and comments first. The reviewer only sees your new summary, so repeat in it every fact and its evidence from the earlier ones that the change still relies on.
