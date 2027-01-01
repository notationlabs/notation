# Notation

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to build and test.

## Release a new version

Release only when the user asks for it. GitHub Actions publishes the packages to npm, so you don't need an npm login. You need push access and a signed-in `gh`.

1. Start from an up-to-date `main` with no uncommitted changes.
2. Check that `.changeset/` has a file for each change that users will notice. Write a missing one by hand, because `pok changeset` needs a terminal:

   ```md [.changeset/short-name.md]
   ---
   "@notation/core": minor
   ---

   Say what changed for someone who uses the package.
   ```

   The `@notation/*` packages share a version. `create-notation` has its own, so it needs its own changeset.

   If `blood/CHANGELOG.md` has an "Unreleased" section, rename it to the next version, such as `## v0.45.0`. Run `pnpm exec changeset status --verbose` to see that version.

   Commit and push what you add.
3. Check that CI passed for the commit you release: `gh run list --workflow pr.test.yaml --branch main`. `pok publish` doesn't check this. If `main` has moved since the tests ran, wait for them to pass again.
4. Run `pnpm exec pok version`. It sets the new versions, writes the changelogs, and pushes the commit and its tags to `main`.
5. Run `pnpm exec pok publish --yes`. It moves the `release` branch to that commit, and waits while GitHub publishes every version that npm doesn't have.

If the publish fails, fix the cause and run step 5 again. It skips the versions that npm already has. Don't push to `release` yourself, because every push to it publishes.

npm can't trust GitHub to publish a package that doesn't exist yet. For a new package, ask the user to run `pnpm exec pok publish --local` once, and then `pnpm exec pok trust --only <name>`. Both need their npm login.

## Update the Notation dependencies

Run `pnpm exec pok update` to move the dependencies on Notation's own packages to their latest versions. It commits the result, but doesn't push it. Add `--dry-run` to list the updates first.
