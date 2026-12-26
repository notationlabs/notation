The issue names a blueprint. Implement it as a resource, following `CONTRIBUTING.md` and `skills/implementing-a-blueprint/SKILL.md`. Read `.factory/prompts/shared.md` first.

Other agents review and test your commit after you finish, and then the hub merges it. So leave out the skill's steps for the pull request and its review. When a skill tells you to ask the user, decide yourself.

The end-to-end test runs again after you finish. It has to be a `*.e2e.test.ts` file in `packages/cloudflare/test`, and it can only use `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. A skipped test counts as a failure. Run it yourself before you finish, and check that it ran.

You're blocked if the resource needs something that you don't have, such as a permission, a test domain, Docker, AWS or a paid service. Name what is missing.

Your summary becomes the pull request's description. Say what you built, what you decided and why, and which facts the blueprint lacked, with the calls that prove them.
