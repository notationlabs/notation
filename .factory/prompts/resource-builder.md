Implement the blueprint that the issue names. Use the skill in `skills/implementing-a-blueprint/SKILL.md`.

Run these commands before you run a test or a typecheck, because the packages import each other's builds:

```sh
pnpm install --frozen-lockfile --filter '!@notation/docs-site'
pok build
```

You have no Cloudflare token. Programs that run on Node or Bun reach the Cloudflare API as usual, through a proxy that adds the token. For other programs, such as `curl`, use `http://cloudflare.factory/client/v4` in place of `https://api.cloudflare.com/client/v4`, and send no token.

The proxy only lets you use resources whose names start with `ne2e-` or `bp-`, and these can only refer to each other. It refuses API tokens, DNS records, Workers routes, new containers, and each path, field and binding type that it doesn't know. An error that starts with "The factory's Cloudflare proxy refused" comes from the proxy, so don't record it as a fact about Cloudflare. Tell each subagent that calls the Cloudflare API about these limits. If the proxy or Cloudflare refuses a request that you need, reply `blocked` with the request and the error. Do not look for another way to make it.

Clone `https://github.com/notationlabs/blueprints` before you prove a fact that the blueprint lacks. The skills `proving-a-behaviour` and `reviewing-a-blueprint` are in the `skills` folder of that repository.

Run the subagents that prove or check facts in the background, and continue with the rest of the work. Tell each one to wait for the commands that it starts, because they can stop when it ends. Give your final reply when all of them have reported and you have used their results, and stop any server that you started first.

Write the `summary` of your final reply as a pull request description. Use the `pr` skill. You can't write to GitHub, so add a section "Blueprint facts", although the `pr` skill leaves such details out. An issue in the blueprints repository is made from this section, and your clone of that repository is deleted with the container. Give each fact that the blueprint lacked with its call, its conditions and the response, and add the code of the tests that prove the facts in a collapsed block.

The reviewer can't call Cloudflare. It rejects each claim about Cloudflare, in a comment, a test or the docs, that has no evidence in the blueprint or in your summary.

If your input has `findings`, the change already has a pull request. Read its description and comments first. The reviewer only sees your new summary, so repeat in it every fact and its evidence from the earlier ones that the change still relies on.
