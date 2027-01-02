# Contributing

Every task in this repository runs through `pok`. Run `pok` on its own to list
the commands, or `pok <command> --help` for one of them.

| Command          | What it does                                                |
| ---------------- | ----------------------------------------------------------- |
| `pok build`      | Build every package                                         |
| `pok dev`        | Watch and rebuild every package                             |
| `pok test run`   | Run the suite once, as CI and the pre-commit hook do        |
| `pok test watch` | Re-run tests on change                                      |
| `pok test e2e`   | Build, then run the end-to-end tests, except the slow tests |
| `pok test slow`  | Run the slow tests, except the end-to-end tests             |
| `pok test blood` | Run the built Blood CLI against a fake cloud                |
| `pok typecheck`  | Type-check every package                                    |
| `pok format`     | Format the repository                                       |
| `pok playground` | Run the private Blood playground on localhost               |

## Developing the Blood SDK

Install Blood 0.0.23, Clang and lld. Run these checks from the repository root, one at a time. Two compilers writing to the same Blood workspace can interrupt each other.

```sh
blood pkg fetch
blood check blood/packages
blood test blood/packages
blood test blood/examples/orders
blood test blood/examples/shop
blood lint blood/packages
```

`blood test` compiles only what the tests reach, so `blood check blood/packages` can fail when the tests pass. Run both.

The tests of the deploy engine run it against a simulated cloud and state store (`blood/packages/cli/world_tests.blood`). They draw random apps, change them, and make one call go wrong. By default they try 8 seeds. After a change to the engine, search more of them:

```sh
blood test blood/packages/cli/engine_tests.blood blood/packages/cli/token_tests.blood --release --seeds 1000:400
```

A failure prints the app, the change and what went wrong, with a command that replays it.

After `pok build`, run `pok test compare` to compare the Blood and TypeScript engines on generated Blood and TypeScript apps. Both engines use the same fake services and SQLite records for each app.

For Blood declarations, CI runs seeds 0 through 23 and the regression cases. Each seed runs twice, starting with opposite engines. The test compares plans before and after each change and before retrying a failed deploy. It checks the live instances, their links and their records independently of the plans.

For a longer run, set `COMPARE_COUNT`. On failure the test prints a replay command and removes steps, resources and dependencies while the same check still fails. To replay a single history, set only `COMPARE_SEED`.

```sh
COMPARE_COUNT=1000 pnpm exec pok test compare
COMPARE_SEED=835 pnpm exec pok test compare
```

For TypeScript apps, CI runs seeds 0 through 2. Each app runs through the CLI and uses custom classes, async params functions and KV. Even seeds start on Blood and odd seeds on TypeScript. The test switches engines for an unchanged deploy, edits the app and switches again. It compares both plans and checks the requests, live data and records. To replay or extend these cases, use the TypeScript seed and count. There is no automatic reduction for these apps.

```sh
TS_COMPARE_SEED=2 pnpm exec pok test compare
TS_COMPARE_SEED=64 TS_COMPARE_COUNT=24 pnpm exec pok test compare
```

Then test the built programs as a user runs them:

```sh
pok build
pok test blood
```

The tests are in `blood/test`. The setup builds the CLI, the simulator and a small app, and builds them again only when their sources change. Each test runs the CLI in a temp directory with real files, SQLite and signals. The tests pass `--live`, but with fake credentials. `blood/test/helpers/bin/curl` sends every cloud call to a fake cloud in the test process, so no call leaves the machine.

| File                 | What its tests cover                                                             |
| -------------------- | -------------------------------------------------------------------------------- |
| `lifecycle.test.ts`  | An app from its first deploy to its destroy, and that deploy does what plan said |
| `interrupt.test.ts`  | A run that is killed at a call to the cloud, then run again                      |
| `concurrent.test.ts` | Commands that run at the same time, leases and Ctrl-C                            |
| `state.test.ts`      | State files that are damaged, or shared with other apps and programs             |
| `agreement.test.ts`  | That `--engine blood` and `--engine typescript` plan and record the same         |
| `flags.test.ts`      | Wrong flags, declarations and settings                                           |
| `starter.test.ts`    | `blood/install.sh`, and the app that `notation new` makes                        |
| `watch.test.ts`      | `notation watch` on edits that work, an edit that doesn't, and Ctrl-C            |

`pok test slow blood` kills runs at more points, and in the middle of reads. Run it when you change the order in which the engine calls the cloud and writes its state. To run one file, pass its name to Vitest:

```sh
pnpm exec vitest run --config vitest.blood.config.ts concurrent
```

CI runs these tests, but not the slow ones.

`blood/packages/notation/agreement.jsonl` holds names, IDs, merges and diffs that the TypeScript SDK worked out, and the Blood tests check that they get the same ones. After a change to one of these in TypeScript, update the file from the repository root and run the Blood tests:

```sh
npx vitest run packages/resource/test/blood-agreement.property.test.ts --update
```

The [Blood README](blood/README.md#work-on-this-checkout) shows how to build the native CLI and simulator. Blood users install both with `blood/install.sh`, which builds the latest `v*` tag, and their apps fetch `blood/packages/notation` from the same tag. The npm packages contain no Blood code. To compare the two versions of the shop, follow [Moving from TypeScript](blood/docs/core/moving-from-typescript.md#compare-the-two-shops-locally). The comparison builds the handlers and plans against temporary stores.

## Documentation and playground

`docs/site.ts` pairs the TypeScript pages in `docs/` with the Blood pages in `blood/docs/`. Give both pages the same path under their language root. When a topic has a different name, use `slugByLanguage` and `labelByLanguage` as in the migration guides.

The playground and its guides in `blood/playground/` stay local. Run `pok playground` from the repository root and open [localhost:4700](http://localhost:4700). The editor saves changes to a copy of the shop in `blood/.out/playground/`. The terminal command `reset` discards those edits, the simulated data and the local deployment.

## Tests

Choose a checking level in the resource issue. Follow [Implementing a blueprint](skills/implementing-a-blueprint/SKILL.md) and the [generator guide](packages/codegen/README.md).

| Level              | Use for                    | Checks                                                                                 |
| ------------------ | -------------------------- | -------------------------------------------------------------------------------------- |
| Core               | User data and live traffic | Shared live test, unit tests of notation logic, full review                            |
| Standard (default) | Ordinary resources         | Shared live test and short review. Unit tests only for custom logic                    |
| Untested           | Niche or paid products     | Typecheck only. Mark the docs **Untested**. Set `untested: true` to refuse replacement |

In the provider's `test/resources/`, supply `<name>.example.ts` with the initial and changed configs. The [shared test](packages/core/test/resource-lifecycle.ts) runs the deployment engine against a provider and checks the recorded keys with live reads. Declare prerequisites inside [the example](packages/codegen/README.md#live-examples). Codegen writes the `<name>.e2e.test.ts` registration. Some hand-written tests also run the built CLI in a temp project. Run live tests with `pok test e2e`. For Core and Standard the builder runs the affected live test once when ready. The hub independently requires the shared test to pass for each new tested resource.

Put unit tests in `<name>.test.ts` or `<name>-deploy.test.ts`. Mock the provider API to check notation logic. Skip cases the blueprint already tests. Use `pok test run` for unit tests.

Two more names say what kind of test a file holds. `pok test run` runs both:

- `<name>.property.test.ts` holds tests that check a property over many
  generated cases, such as random states or every step that a deploy can crash
  at.
- `<name>.oracle.test.ts` holds tests that compare the code with a brute-force
  search for the right answer.

The tests of the reconciler are in folders by subject, under
`packages/reconciler/test`:

| Folder               | What its tests cover                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `apply-graph/`       | The order in which deploy and destroy change resources, dependency cycles, and what runs at once                                 |
| `credentials/`       | Credentials that resources issue, load, take and rotate                                                                          |
| `plan/`              | What plan shows, and the overrides such as `--replace`                                                                           |
| `recovery/`          | What follows an operation that was interrupted or failed, creates that take over a resource that exists, and the deployment hold |
| `replace/`           | Replaces: delete-first, create-first, with dependents, and requested with `--replace`                                            |
| `retired-instances/` | Instances that a replace left behind, and that are still to be deleted                                                           |
| `state/`             | What deploy records about a resource, and how it writes and reads the records                                                    |
| `values/`            | Values in params and outputs: validation, refs, contributions and generated names                                                |
| `helpers/`           | No tests: the fake cloud, the runtimes in memory, and generators and checks                                                      |

The files outside a folder cover one module or one subject each, such as
`drift.test.ts`.

### Slow tests

A test of any kind that takes minutes has the tag `slow`, which
`vitest.tags.ts` defines. `pok test run` and `pok test e2e` leave those tests
out. To tag a whole file, put this comment at the top of it:

```ts
/** @module-tag slow */
```

To tag one test, pass `{ tags: ["slow"] }` as its second argument. A package
with slow end-to-end tests also needs a `test:e2e:slow` script, as
`packages/cloudflare` has.

| Command             | What it runs                                      |
| ------------------- | ------------------------------------------------- |
| `pok test slow`     | The slow tests that deploy to no provider account |
| `pok test slow e2e` | Build, then the slow end-to-end tests             |

To run them on GitHub, in parallel, start the workflow on a pushed branch. It takes up to an hour:

```sh
gh workflow run slow-tests.yaml --ref <branch>
```

`pok test slow` runs the tests with the tag, and then goes beyond it.
`apply-graph.property.test.ts` and `apply-graph.oracle.test.ts` in
`packages/reconciler/test/apply-graph` build and deploy random states.
`pok test run` runs them at a single seed, so that the suite stays quick, and
`pok test slow` runs them again at more seeds and counts. Run it when you change
`buildApplyGraph`, or the reconciler code that the deploys go through. It can
take an hour.

It has a job for the tagged tests, and jobs for the random tests, each at one
seed. Each job is a Vitest process, and `SLOW_JOBS` of them run at once
(default 3). It writes a log of each job under `tmp/slow`, and a report of the
counts for each seed. A job fails when a test fails, and also
when no test that one of its `-t` filters matches passed, as Vitest skips the
tests that `-t` does not match without failing.

`upgrade/upgrade.test.ts` continues deploys that old releases started. A small
part of it, `upgrade/resume.test.ts`, runs in `pok test run`. Run the slow test
when you add, rename or move a step of a deploy, and record its journals again
after each release (see
[Upgrade Outcomes](docs/internals/durable-execution.md#upgrade-outcomes)).

To run one slow file, pass the tag and its path to Vitest:

```
pnpm exec vitest run --tags-filter slow packages/reconciler/test/credentials/credential-crash.property.test.ts
```

### End-to-end tests

`pok test e2e` deploys to real Cloudflare and AWS accounts. It reads these
variables from the environment:

| Variable                                                               | Used by                                                                                                              |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`                        | The Cloudflare tests                                                                                                 |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`             | The AWS tests, and the Cloudflare `ContainerRegistry` test                                                           |
| `NOTATION_E2E_CLOUDFLARE_ECR_PULL_ACCESS_KEY_ID`                       | The Cloudflare `ContainerRegistry` test                                                                              |
| `NOTATION_E2E_CLOUDFLARE_ECR_PULL_SECRET_ACCESS_KEY`                   | The Cloudflare `ContainerRegistry` test                                                                              |
| `NOTATION_E2E_CLOUDFLARE_ZONE_NAME`, `NOTATION_E2E_CLOUDFLARE_ZONE_ID` | The Cloudflare `DNSRecord`, `R2CustomDomain` and `WorkersRoute` tests, which add names to this zone of your account. |

A Cloudflare test is skipped when its variables are missing. An AWS test fails.

`pok test e2e` leaves out the tests with the tag `slow`. Today they are the
tests of the Cloudflare container resources, which build and push images and
wait for rollouts, the `R2CustomDomain` test, which waits for a certificate,
and the `VectorizeMetadataIndex` test, which waits for Cloudflare to process
each change. Run them with `pok test slow e2e` when you change the code they
test.

Both commands run a turbo task for each package that has end-to-end tests.
turbo skips a package whose tests passed before with the same inputs, and
prints the logs of that run. The inputs are the package's files, the files of
the packages it depends on, `vitest.e2e.config.ts`, `vitest.tags.ts`,
`CLOUDFLARE_ACCOUNT_ID`, `AWS_REGION`,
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

Add `--tags-filter slow` for a file with the tag `slow`.

The Cloudflare `ContainerImage` test and the container test of `$durableObject`
build an image with Docker, and are skipped unless the Docker daemon is running.

A test with the tag `cost` uses a resource that the provider bills for
outside its free tier, and no command runs it. On Cloudflare, it is the
`R2Bucket` test of a change to the storage class, which makes an
InfrequentAccess bucket. InfrequentAccess has no free tier, and R2 rounds its
operations up to a million, so one run costs about $10 in each billing period.
On AWS, they are the tests of resources with an hourly price, such as
databases, caches and load balancers. Most of them cost less than $0.20 and
take up to an hour. To run a file with such a test, build, then pass a filter
that admits `cost`:

```
pok build
pnpm exec vitest run --config vitest.e2e.config.ts --tags-filter '!slow && !bench' packages/aws/test/resources/rdsdb-instance.e2e.test.ts
```

Use it only in an account where you can pay for what a failed test leaves
behind, and check the account afterwards. AWS charges for a database or a
cluster until you delete it. The policy `e2e-user.json` below doesn't cover
the AWS tests with this tag.

The accounts need:

- Cloudflare: a token with Edit on Workers Scripts, Workers R2 Storage, Workers
  KV Storage, Containers, Secrets Store, Vectorize, Artifacts, Access: Policies
  and Account API Tokens, and on DNS and Workers Routes of the test zone. It
  also needs Tag Write, for the tags of R2 buckets, queues and D1 databases,
  Queues Edit and D1 Edit, for queues, for D1 databases and for the check for
  leftovers of both that ends every test file. The tests of other services need
  the permissions that the services' pages in `docs/providers/cloudflare/`
  name. The account needs a workers.dev subdomain, a Secrets Store and a Zero
  Trust organization. Only the tests with the tag `paid` need the Workers Paid
  plan.
- AWS: a user or role with the policy in `packages/aws/test/policies/e2e-user.json`,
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

### Blood CLI on Cloudflare and AWS

After the build, use Node 26, Blood 0.0.23 and curl 8.3 or later. These
tests have a separate Vitest configuration. Rehearse them before using an
account. Both commands below use local fakes and workerd, even when the shell
has provider credentials.

```sh
NOTATION_BLOOD_E2E=dry pnpm exec vitest run --config vitest.blood-live.config.ts
NOTATION_BLOOD_E2E=dry pnpm exec vitest run --config vitest.blood-live.config.ts --tags-filter slow
```

The dry run prints creates and deletes with simulated IDs. The slow rehearsal
repeats the cases with provider refusals, interrupted writes and failed test
steps. Each repetition uses a new prefix. The normal Blood suite also runs
the dry run.

These commands build only the Blood CLI and the fixture app. A build uses all
of your cores. Set `BLOOD_JOBS`, for example to `2`, to limit the number of
compiler jobs.

The following commands **use real accounts**. Run just a named test with
`-t secrets`, `-t pipeline`, `-t SQS` or, on the slow command, `-t coordinator`.

```sh
NOTATION_BLOOD_E2E=live pnpm exec vitest run --config vitest.blood-live.config.ts
NOTATION_BLOOD_E2E=live pnpm exec vitest run --config vitest.blood-live.config.ts --tags-filter slow
```

Use the provider variables above. Cloudflare needs Workers Scripts, D1,
Queues and Workflows access and a workers.dev subdomain. AWS needs the SQS
permissions in the test policy. The tests publish temporary Workers, replace
an empty D1 database and replace a pair of SQS queues with FIFO queues. They
send no messages and start no workflow instances. The coordinator test waits
a minute for a lease to expire.

Each test prints its prefix and project directory. It uses a separate Worker
name for each coordinator and never runs concurrent installs. If cleanup
fails, check `created.jsonl` in the retained project against the provider
before deleting anything. A lost create response can leave a resource out of
that file. Prefix matches alone do not establish ownership.

## Publishing Packages

Record user-visible Blood changes in the [Blood release notes](blood/CHANGELOG.md). For user-visible npm changes, create a changeset with the following command.

```
pok changeset
```

Before a framework release, give the unreleased Blood notes the version in the release plan and commit them so they ship in the tag. On the main branch, consolidate changesets and bump the package versions.

```
pok version
```

The Blood packages have the same version as the `@notation/*` packages. Blood users install them from the Git tag, so they need no publish step. When the version of `@notation/*` changes, `pok version` also updates `blood/packages/*/package.blood`, the CLI version, the tags in the Blood docs and the example in `blood/install.sh`.

Then publish every version that isn't on the NPM registry yet:

```
pok publish
```

This moves the `release` branch to the current commit of `main`, and waits while GitHub Actions publishes it. If the run fails, run the command again.

Before you publish a new package for the first time, run `pok setup-publishing --only <name>`. It creates the package on npm with an empty placeholder version, and lets GitHub Actions publish it. Release the package within 2 days, or npm takes that permission away.
