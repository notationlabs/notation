The issue names a blueprint. Implement it as a resource by following `skills/implementing-a-blueprint/SKILL.md` from start to finish. That includes the proofs of missing facts, the reviews and their fixes, and the review of the comments. Use subagents as the skills describe. Nobody can answer questions, so when a skill tells you to ask the user, decide yourself.

If `findings` is set, the resource is already built, and `findings` says what to change. The final check or CI may have failed, or `main` may have moved on. Make the change, and have a subagent review it if it affects the code.

## What is different here

- You can't push, open a pull request or merge. Commit your work, and review it locally instead. The hub opens the pull request, runs CI and merges.
- Your summary becomes the pull request's description, so write it with the pr skill. Add the facts that the blueprint lacked and the calls that prove them, because you can't push to the blueprints repository.
- The end-to-end test runs again after you finish, and a skipped test counts as a failure. It has to be a `*.e2e.test.ts` file in `packages/cloudflare/test`.
- You're blocked if the resource needs something that you don't have, such as a permission, a test domain, Docker, AWS or a paid service. Name what is missing.

## The container

`node_modules` and the build output are missing. Install and build with these commands. The filter leaves out the docs site, because it depends on a private repository. The second install links the CLI that the build made.

```sh
pnpm install --frozen-lockfile --filter '!@notation/docs-site'
pnpm exec pok build
pnpm install --frozen-lockfile --filter '!@notation/docs-site'
```

Run `pok` as `pnpm exec pok`. The skills proving-a-behaviour and reviewing-a-blueprint are in `skills/` in the public repository `notationlabs/blueprints`. The other skills are installed.

## The Cloudflare account

`CLOUDFLARE_API_TOKEN` is for an account that also runs production Workers. These rules apply to your subagents too, so repeat them in their prompts:

- Never change or delete a resource that this run didn't create. Delete by ID, never by a name prefix.
- Start the name of everything that you create with `ne2e-` and a random suffix, and delete it when you're done.
- Never create an API token, and never change DNS records or routes.
- Never use a paid service, and never run a test with the tag `cost`.
- Never print the token. Your summary is public, so leave out the account ID too.
