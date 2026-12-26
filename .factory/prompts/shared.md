# Working in this container

- `node_modules` and the build output are missing. Install and build with these commands. The filter leaves out the docs site, because it depends on a private repository. The second install links the CLI that the build made.

  ```sh
  pnpm install --frozen-lockfile --filter '!@notation/docs-site'
  pnpm exec pok build
  pnpm install --frozen-lockfile --filter '!@notation/docs-site'
  ```

- Run `pok` as `pnpm exec pok`.
- Run only the tests that the change affects. CI runs the full suite on the pull request.
- There is no Docker, and there are no credentials for AWS or GitHub.
- The skills proving-a-behaviour and reviewing-a-blueprint are in `skills/` in the public repository `notationlabs/blueprints`. The other skills that notation's skills name, such as code-comments, are installed.

# The Cloudflare account

If you have `CLOUDFLARE_API_TOKEN`, it's for an account that also runs production Workers. These rules apply to you and to every subagent that you start, so repeat them in its prompt:

- Never change or delete a resource that this run didn't create. Delete by ID, never by a name prefix.
- Start the name of everything that you create with `ne2e-` and a random suffix, and delete it when you're done.
- Never create an API token, and never change DNS records or routes.
- Never use a paid service, and never run a test with the tag `cost`.
- Never print the token. Your summary is public, so leave out the account ID too.

# Asking for a fix

After a fix, all of the reviews and tests run again, and a job allows only 3 fixes. So ask for a fix only when a problem should stop the merge, and report all of these problems at once. Mention smaller points in your summary, and approve.
