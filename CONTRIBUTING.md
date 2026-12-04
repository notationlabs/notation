# Contributing

Every task in this repository runs through `pok`. Run `pok` on its own to list
the commands, or `pok <command> --help` for one of them.

| Command             | What it does                                                |
| ------------------- | ----------------------------------------------------------- |
| `pok build`         | Build every package                                         |
| `pok dev`           | Watch and rebuild every package                             |
| `pok test run`      | Run the suite once, as CI and the pre-commit hook do        |
| `pok test watch`    | Re-run tests on change                                      |
| `pok test e2e`      | Build, then run the end-to-end tests, except the slow tests |
| `pok test e2e-slow` | Build, then run the slow end-to-end tests                   |
| `pok typecheck`     | Type-check every package                                    |
| `pok format`        | Format the repository                                       |

## The blueprints repo

The R2 resources and `LambdaLogGroup` use the clients that the blueprints repo
generates, from the package `@notation/blueprints`. The package is not
published yet, so the overrides in `pnpm-workspace.yaml` link it, and
`@notation/blueprints-schema`, from a clone of the blueprints repo:

```
"@notation/blueprints": link:../../blueprints/blueprints
"@notation/blueprints-schema": link:../../blueprints/schema
```

A `link:` path is relative to the notation checkout. These paths go up two
directories, so they assume a notation checkout in a worktree directory, next
to the blueprints clone:

```
notation.dev/
  blueprints/               the clone of the blueprints repo
  worktrees/
    <worktree>/             a worktree of the notation repo
```

A primary clone of the notation repo at `notation.dev/notation` is one
directory up from the blueprints clone, not two. There, change both overrides
to `link:../blueprints/blueprints` and `link:../blueprints/schema`, and don't
commit the change.

Build the package in the blueprints clone, then install in the notation
checkout:

```
pnpm --filter @notation/blueprints build
pnpm install
```

## Tests

The tests of a provider mirror its source. Each resource or construct has two
files side by side, such as `test/resources/workers/worker-script.test.ts` and
`test/resources/workers/worker-script.e2e.test.ts`:

- `<name>.test.ts` holds the unit tests. They mock the provider's API, and
  `pok test run` runs them.
- `<name>.e2e.test.ts` holds the end-to-end tests. They write a project to a
  temp directory, run the built CLI's `deploy` and `destroy` in it, and check
  the result in a real account with the provider. `pok test run` and the
  pre-commit hook leave them out. Run them with `pok test e2e`.

### End-to-end tests

`pok test e2e` deploys to real Cloudflare and AWS accounts. It reads these
variables from the environment:

| Variable                                                               | Used by                                                                                              |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`                        | The Cloudflare tests                                                                                 |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`             | The AWS tests, and the Cloudflare `ContainerRegistry` test                                           |
| `NOTATION_E2E_CLOUDFLARE_ECR_PULL_ACCESS_KEY_ID`                       | The Cloudflare `ContainerRegistry` test                                                              |
| `NOTATION_E2E_CLOUDFLARE_ECR_PULL_SECRET_ACCESS_KEY`                   | The Cloudflare `ContainerRegistry` test                                                              |
| `NOTATION_E2E_CLOUDFLARE_ZONE_NAME`, `NOTATION_E2E_CLOUDFLARE_ZONE_ID` | The Cloudflare `R2CustomDomain` test. A zone in the test account. The test attaches a name under it. |

A Cloudflare test is skipped when its variables are missing. An AWS test fails.

`pok test e2e` leaves out the slow tests, which `vitest.e2e.config.ts` lists
in `slow`. Each takes several minutes. Today they are the tests of the
Cloudflare container resources, which build and push images and wait for
rollouts. Run them with `pok test e2e-slow` when you change the code they
test.

Both commands run a turbo task for each package that has end-to-end tests.
turbo skips a package whose tests passed before with the same inputs, and
prints the logs of that run. The inputs are the package's files, the files of
the packages it depends on, `vitest.e2e.config.ts`, `CLOUDFLARE_ACCOUNT_ID`,
`AWS_REGION`, `NOTATION_E2E_CLOUDFLARE_R2_INFREQUENT_ACCESS` and whether the
Docker daemon is running. turbo can't see a change at a provider, such as a
change to its API. To run every package, set `TURBO_FORCE=true`:

```
TURBO_FORCE=true pok test e2e
```

To run one file, build, then pass its path to Vitest:

```
pok build
pnpm exec vitest run --config vitest.e2e.config.ts packages/cloudflare/test/resources/kv-namespace.e2e.test.ts
```

The Cloudflare `ContainerImage` test and the container test of `$durableObject`
build an image with Docker, and are skipped unless the Docker daemon is running.

The `R2Bucket` test of a change to the storage class is skipped unless
`NOTATION_E2E_CLOUDFLARE_R2_INFREQUENT_ACCESS` is set. It creates an
InfrequentAccess bucket, which has a monthly minimum charge.

The accounts need:

- Cloudflare: a token with Edit on Workers Scripts, Workers R2 Storage, Workers
  KV Storage, Containers, Secrets Store and Account API Tokens. The account
  needs a workers.dev subdomain, a Secrets Store and the Workers Paid plan.
- AWS: an IAM user with the policy in `packages/aws/test/policies/e2e-user.json`,
  and a second user that can only pull images, with the policy in
  `packages/aws/test/policies/ecr-pull-user.json`.

Each run names what it creates with `ne2e-` and a random suffix, and deletes it
when it ends. A run that is killed leaves its resources behind. You can delete
anything whose name starts with `ne2e-`, except a `ne2e-lock-*` secret that is
less than 60 minutes old: that is a lock another run holds.
Delete a repository in the Cloudflare registry with
`wrangler containers images delete`.

## Publishing Packages

Create a changeset, when a change should result in a version bump:

```
pok release changeset
```

From the main branch, consolidate changesets, bumping the versions of affected packages:

```
pok release version
```

Then publish to the NPM registry:

```
pok release publish
```
