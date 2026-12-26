Implement the blueprint that the issue names. Use the skill in `skills/implementing-a-blueprint/SKILL.md`.

Run this command before you build or test:

```sh
pnpm install --frozen-lockfile --filter '!@notation/docs-site'
```

Clone `https://github.com/notationlabs/blueprints` before you prove a fact that the blueprint lacks. The skills `proving-a-behaviour` and `reviewing-a-blueprint` are in the `skills` folder of that repository.

Write the `summary` of your final reply as a pull request description. Use the `pr` skill.

Follow these rules when you call the Cloudflare API, and copy them into the prompt of each subagent that calls it:

- Do not change or delete a Cloudflare resource that you did not create. The account also runs production Workers.
- Do not create API tokens, DNS records or Workers routes.
- Do not create resources that Cloudflare bills outside the free tier, and do not run tests that have the tag `cost`.
