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
| `pok test sweep`    | Run the random tests of the apply graph at more seeds       |
| `pok typecheck`     | Type-check every package                                    |
| `pok format`        | Format the repository                                       |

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
- `<name>.e2e-slow.test.ts` holds end-to-end tests that take several minutes.
  `pok test e2e` leaves them out. Run them with `pok test e2e-slow`.

### The sweep of the apply graph

`packages/reconciler/test/apply-graph-random.test.ts` builds and deploys
random states. `pok test run` runs it at a single seed, so that the suite
stays quick. `pok test sweep` runs it at more seeds and counts, and takes
30 to 60 minutes. Run it when you change `buildApplyGraph`, or the reconciler
code that the deploys go through. It runs `SWEEP_JOBS` Vitest processes at
once (default 3), and writes a log and a report of the counts for each seed
under `tmp/sweep`. A seed fails when a test fails, and also when no test
that one of its `-t` filters matches passed, as Vitest skips the tests that
`-t` does not match without failing.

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

`pok test e2e` leaves out the slow tests, which are the files named
`<name>.e2e-slow.test.ts`. Each takes several minutes. Today they are the tests of the
Cloudflare container resources, which build and push images and wait for
rollouts, and the `R2CustomDomain` test, which waits for a certificate. Run
them with `pok test e2e-slow` when you change the code they test.

Both commands run a turbo task for each package that has end-to-end tests.
turbo skips a package whose tests passed before with the same inputs, and
prints the logs of that run. The inputs are the package's files, the files of
the packages it depends on, `vitest.e2e.config.ts`, `CLOUDFLARE_ACCOUNT_ID`,
`AWS_REGION`, `NOTATION_E2E_CLOUDFLARE_R2_INFREQUENT_ACCESS`,
`NOTATION_E2E_CLOUDFLARE_ZONE_NAME`, `NOTATION_E2E_CLOUDFLARE_ZONE_ID` and
whether the Docker daemon is running. turbo can't see a change at a provider, such as a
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

Each run names what it creates with `ne2e-` and a random suffix. When it ends,
it destroys its deployment and deletes what it created through the API, by
the IDs it got when it created them. The accounts also hold resources that the
tests didn't create, so a run never deletes by name prefix. It lists the
resources whose name starts with its prefix, and fails and names them if any
are left, keeping the project and its state under `packages/*/tmp`. A run
that is killed leaves its resources behind. Check them before you delete them
by hand, and leave a `ne2e-lock-*` secret that is less than 60 minutes old:
that is a lock another run holds.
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
