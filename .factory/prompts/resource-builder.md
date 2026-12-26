Implement the blueprint that the issue names. Use the skill in `skills/implementing-a-blueprint/SKILL.md`.

Run this command before you build or test:

```sh
pnpm install --frozen-lockfile --filter '!@notation/docs-site'
```

Do not create API tokens, DNS records or Workers routes, and tell each subagent that calls the Cloudflare API the same. If the Cloudflare token lacks a permission that you need, reply `blocked` and name the permission.

Clone `https://github.com/notationlabs/blueprints` before you prove a fact that the blueprint lacks. The skills `proving-a-behaviour` and `reviewing-a-blueprint` are in the `skills` folder of that repository.

Write the `summary` of your final reply as a pull request description. Use the `pr` skill. You can't push to the blueprints repository, so add a section "Blueprint facts" with the facts that the blueprint lacked and their evidence, although the `pr` skill leaves such details out.
