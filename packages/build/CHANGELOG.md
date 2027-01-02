# @notation/build

## 0.46.0

### Patch Changes

- Updated dependencies [e12fd29]
- Updated dependencies [78ac7d1]
- Updated dependencies [8cacdee]
- Updated dependencies [7e45222]
- Updated dependencies [60a39d2]
  - @notation/core@0.46.0
  - @notation/resource@0.46.0

## 0.45.0

### Patch Changes

- Updated dependencies [72634d9]
- Updated dependencies [4b14242]
  - @notation/resource@0.45.0
  - @notation/core@0.45.0

## 0.44.0

### Patch Changes

- Updated dependencies [cda7995]
  - @notation/core@0.44.0
  - @notation/resource@0.44.0

## 0.43.1

### Patch Changes

- Updated dependencies [1cf1b76]
  - @notation/core@0.43.1
  - @notation/resource@0.43.1

## 0.43.0

### Patch Changes

- Updated dependencies [6d5a0a9]
- Updated dependencies [73444a8]
  - @notation/resource@0.43.0
  - @notation/core@0.43.0

## 0.42.0

### Patch Changes

- Updated dependencies [ce7c99e]
  - @notation/core@0.42.0
  - @notation/resource@0.42.0

## 0.41.0

### Minor Changes

- a4fa6f9: **A deploy that deletes data now needs your approval.** This can stop a CI job that worked before. `deploy` lists what would be lost, such as the messages in a queue, and asks. If it can't ask, it changes nothing, exits with code 3 and prints a command with `--approve <code>`. The code approves only that list, for that app and stage. `notation destroy` works in the same way, and asks before it deletes anything.

  Pass `--yes` to go on without a question, for example in a job that removes preview stages. `watch` never deletes data.

  `deployApp` and `destroyApp` have an `approval` option. Without it, they refuse to delete data. Pass the `approval` from `reviewApp`, or `"all"`.

  Each resource class has to set `deletes` to the name of the data that a delete loses, such as `"messages"`, or to `false`:

  ```ts
  const queue = resource<QueueSchema>({
    type: "aws/sqs/Queue",
    provider: "@notation/aws/resources",
    deletes: "messages",
  });
  ```

### Patch Changes

- a4fa6f9: A build error names the file, line and column, without Notation's own stack.
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [805b6ea]
- Updated dependencies [a4fa6f9]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
  - @notation/core@0.41.0
  - @notation/resource@0.41.0

## 0.40.0

### Patch Changes

- Updated dependencies [74d0ea4]
- Updated dependencies [e037054]
  - @notation/core@0.40.0
  - @notation/resource@0.40.0

## 0.39.1

### Patch Changes

- Updated dependencies [7a55602]
  - @notation/core@0.39.1
  - @notation/resource@0.39.1

## 0.39.0

### Patch Changes

- @notation/core@0.39.0
- @notation/resource@0.39.0

## 0.38.0

### Patch Changes

- Updated dependencies [34fbf20]
  - @notation/core@0.38.0
  - @notation/resource@0.38.0

## 0.37.0

### Patch Changes

- Updated dependencies [ba443db]
  - @notation/core@0.37.0
  - @notation/resource@0.37.0

## 0.36.0

### Patch Changes

- Updated dependencies [97b31eb]
- Updated dependencies [97b31eb]
- Updated dependencies [97b31eb]
  - @notation/core@0.36.0
  - @notation/resource@0.36.0

## 0.35.0

### Patch Changes

- Updated dependencies [db559b5]
  - @notation/resource@0.35.0
  - @notation/core@0.35.0

## 0.34.0

### Patch Changes

- @notation/core@0.34.0
- @notation/resource@0.34.0

## 0.33.0

### Patch Changes

- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
  - @notation/resource@0.33.0
  - @notation/core@0.33.0

## 0.32.1

### Patch Changes

- @notation/core@0.32.1
- @notation/resource@0.32.1

## 0.32.0

### Patch Changes

- 99c1dac: A Worker whose default export is a `WorkerEntrypoint` class with only RPC methods now deploys. Cloudflare refused its upload with "The uploaded script has no registered event handlers. (10068)", because the default export had no event handler, such as `fetch`, and no named export was a class or a function. The bundle of a `$worker`, or of `bundle()` with `platform: "workerd"`, now also exports a default-exported class by its name, such as `export { Github }`. When the module already exports another value under that name, the class takes the name with a suffix, such as `Github_1`.
  - @notation/core@0.32.0
  - @notation/resource@0.32.0

## 0.31.0

### Patch Changes

- Updated dependencies [2fac64b]
  - @notation/core@0.31.0
  - @notation/resource@0.31.0

## 0.30.0

### Patch Changes

- Updated dependencies [047890f]
- Updated dependencies [54814df]
- Updated dependencies [91cae50]
- Updated dependencies [91cae50]
  - @notation/resource@0.30.0
  - @notation/core@0.30.0

## 0.29.0

### Patch Changes

- Updated dependencies [d657c95]
  - @notation/resource@0.29.0
  - @notation/core@0.29.0

## 0.28.1

### Patch Changes

- Updated dependencies [b20b20f]
  - @notation/core@0.28.1
  - @notation/resource@0.28.1

## 0.28.0

### Patch Changes

- Updated dependencies [b9606bb]
  - @notation/core@0.28.0
  - @notation/resource@0.28.0

## 0.27.1

### Patch Changes

- @notation/core@0.27.1
- @notation/resource@0.27.1

## 0.27.0

### Patch Changes

- @notation/core@0.27.0
- @notation/resource@0.27.0

## 0.26.0

### Minor Changes

- 5436b53: Output refs are typed as refs (RFC 0027). `resource.outputRef(key)` returns an `OutputRef<T>`, `resource.credentials.<name>` a `CredentialRef<T>`, and `resource["~state"].outputRef(key)` a `StateRef<T>`. A ref used as a string, such as `new URL(queue.url)`, now fails the type check. `outputRef` no longer removes `undefined` from an optional output.

  - `@notation/resource` exports the types `Input<T>`, `DeepInput<T>`, `Resolved<T>`, `ResolvedValues<T>` and `Derived<T>`, and `text`, `all` and `map` to compute with refs: `` text`${queue.arn}-*` ``, `api.url.map((url) => new URL(url).host)`. `isDerived` checks whether a value is a derived value. Plan shows a derived value once its refs are known, and only its own path is unknown before then. A resource's `config` and `contribute` take `DeepInput` of the params. `text` and `all` are marked `@resource`, so a function bundle that calls them fails to build.
  - Each ref has a `kind`: `"output"`, `"credential"` or `"state"`. `StateOutputRef` is removed: a `~state` ref has the kind `"state"`. `isCredentialRef` and `isStateRef` check the kind. `outputRef(key)` throws for a credential key: use `credentials.<key>`.
  - `deriveParams` receives config, and the config of its dependencies, with their refs filled in. At plan, reading an unknown ref in config throws `PendingOutput`. So does reading a credential that plan expects deploy to rotate. Reading a value in config that is a ref to the resource's own physical name, or a credential, throws, at plan and at deploy. A `deriveParams` that annotates `deps` types it as `ResolvedDependencies<Deps>`. A helper that `deriveParams` calls with `deps.x`, and that types its argument as a resource instance type such as `WorkerScriptInstance`, must type it as `ResolvedDependency<WorkerScriptInstance>` instead, because the type of `deps.x` leaves out the instance's private members. `@notation/resource` exports `ResolvedDependency`. Each entry of `deps` is now a view of the dependency, an object whose prototype is the dependency, at plan and at deploy, so `deps.x === x` is false. Before, deploy passed the instance. The `config` of each view is a copy, so a change to `deps.x.config` doesn't change `x.config`.
  - `contribute` takes a `~state` ref only where the value can be `undefined`, because the ref resolves to `undefined` when state has no record. A contribution can leave out a field of an object, but not an item of an array: `DeepPartial` keeps the items of an array required, and so does the type of the items that `collect` receives. A `collect` rule can declare items narrower than that, and `contribute` takes the declared type. A read result (`Result<S>`) is typed with `DeepPartial` too, so the items of an array in a read result are now required too. A Worker script's `Bindings` and `DurableObjectTransferSources` take whole items, where they took any value, and a Lambda role policy's `PolicyDocument` takes whole statements.
  - `contribute(fn, { deps })` is deprecated, on a resource and on `kvJson()`. Contribute values with `text`, `map` or `all` instead. At deploy, the function receives the config of its deps with their refs filled in, as at plan. Its `deps` is typed as `ResolvedDependencies<Deps>`.
  - A `map` function that returns a promise, a function, or an object that is not a plain object or an array, such as a `URL` or a `Date`, fails, at any depth.
  - `OutputRefStringError` names `text` and `map` as the fix.
  - `@notation/aws`: `queue.arn`, `queue.url`, `bus.arn` and `bus.name` are `OutputRef<string>`. A dead-letter queue's `queue` and a `PolicyStatement`'s `Resource` take `Input<string>`. A `$lambda`'s `env` is `EnvVars`, a `Record<string, Input<string> | CredentialRef<string>>`. `lambda.env()` and `LambdaEnv` give plain values, and a credential as a `string`. `lambda.env()` throws outside the function, where it returned the declared values, which can be refs. A test that imports a function's module and calls `env()` must resolve imports with the `notation-runtime` export condition. The role policy's params hold `ResolvedPolicyStatement`. `@notation/aws/lambda` exports the types `OutputRef`, `CredentialRef`, `Derived`, `Resolved` and `ResolvedValues`, which the type of a declaration names.
  - `@notation/cloudflare`: a Worker's binding takes `Input<string> | CredentialRef<string>`. An output ref or a derived value that isn't a credential binds as plain text, where it failed before. A Worker that binds a `~state` ref fails. A Worker can bind an R2 bucket whose `Jurisdiction` is a ref or a derived value, and plan shows that binding as unknown until the jurisdiction is known. `environmentVariables` of a container take `Record<string, Input<string>>`, and `kvJson()`'s `value` and `contribute` take `DeepInput`. When the `Condition`, `ExpiresOn` or `NotBefore` of an `AccountToken` holds an unknown ref, plan marks every param that config doesn't set as unknown. Before, only the path of the ref was unknown. `@notation/cloudflare/workers` exports the same types as `@notation/aws/lambda`, for the type of a Worker declaration.
  - `@notation/build`: `Bundle` types its config as plain values. The analysis of a module counts a tagged template, such as `` text`…` ``, as a call of its tag.

- c8f08a2: Infra code reads a Worker's URL while infra runs (RFC 0026). `$worker` and `worker()` return a value with `url`, an `OutputRef<string>` of the Worker's workers.dev URL, which config, a contribution or a binding takes, and `text`, `map` and `all` compute with: `` text`${api.url}/github/webhook` ``.

  - `@notation/resource` exports `deferredOutputRef({ resourceId, key, resolve })`, which makes a ref to an output of a resource that is created once the infra modules have loaded. The key and the ref's type come from the type of the resource that `resolve` returns. `OutputRef.resource` is a getter. For a deferred ref, its first read calls `resolve`, and a read while the modules load throws. Each ref has `resourceId`, which `OutputRefStringError` and the canonical form of a ref read, so neither finds the resource.
  - `@notation/cloudflare`: `url` is the same ref on each read, and is not enumerable, so a copy made with spread syntax has none. A resource that holds it depends on the Worker's `WorkerSubdomain`. For `url: false`, the type has no `url`, and a read throws. `url` is typed from the `url` option, and a `boolean` that isn't a literal gives `url`.
  - A Worker's plain text binding to an output ref or a derived value is a contribution to its script, as a service binding is. So a Worker can bind its own URL with `addBindings(api, { OWN_URL: api.url })`, and two Workers can bind each other's. On the first deploy, such a Worker is uploaded twice. Before, such a binding was in the script's config. An existing Worker that binds an output ref or a derived value is updated once on its first deploy after this release: those bindings are now contributions, so they come after the fixed bindings, in canonical order.
  - A container's `environmentVariables` can be a function, which is called once every infra module has loaded, so it can name the Worker that hosts the namespace. Annotate its return type, `Record<string, Input<string>>`, when it names a Worker that binds the namespace.
  - `@notation/build` parses an `outputs:` clause in the `@declaration` mark. A runtime build fails a module that reads a listed output of a declaration, such as `api.url` in Worker code, and names the file and line. The runtime `$worker` throws for a read that the build can't follow.

### Patch Changes

- Updated dependencies [fec8033]
- Updated dependencies [5436b53]
- Updated dependencies [c8f08a2]
  - @notation/core@0.26.0
  - @notation/resource@0.26.0

## 0.25.0

### Minor Changes

- a54a8a4: `@notation/build/resources` exports `bundle()` and the `Bundle` resource. A bundle takes an entry and generated modules, and deploy builds it with Rolldown, with the build options of a `$lambda` or `$worker` bundle. Its params hold the hash of the file that it writes, and its outputs have the shape of a `std.fs.File`. `BundleLike` and `isBundle()` describe and recognise a bundle, including one from another installed copy of the package. Each build writes `dist/.bundles/<id>/inputs.json`, so a plan skips the build when no input has changed.

  - `lambda()` accepts a bundle built for `node` as its `code`, and calls `index.<handler>`. `@notation/aws` and `@notation/cloudflare` now depend on `@notation/build`.
  - `@notation/cloudflare/workers` exports `worker()`, which declares a Worker whose code is a bundle built for `workerd`. It binds the same values as `$worker`, and hosts a Durable Object namespace whose class the bundle's entry exports.
  - `notation watch` redeploys when a file that a bundle read changes, outside `node_modules`.
  - `@notation/build` exports `functionBuildOptions()`, the full Rolldown options of a function's bundle. The runtime builds of `notation compile` now run with the real path of the project root as their `cwd`. In a project whose root path is a symlink, the code of each existing `$worker` and `$lambda` changes once, because Rolldown writes paths in the output relative to `cwd`. The next deploy redeploys each of these functions once.

- cf72708: `$worker` takes `entrypoint`, the class that the module exports as its default. A Worker that binds it gets `Service<Class>` in `env` when the class is a `WorkerEntrypoint`, so its RPC calls are typed, and a `Fetcher` otherwise. `Worker` has a second type parameter for the class. The build fails when `entrypoint` is not the class that the module declares and exports as its default, or when the module declares the class after `$worker`.

  - `worker()` takes `entrypoint` as a marker from `entrypointType<typeof Class>()`, which `@notation/cloudflare/workers` exports. The build doesn't check the marker.
  - `addBindings(worker, bindings)` adds bindings to a Worker from `$worker` or `worker()` from other infra code. The Worker resolves them with its own bindings. `WorkerEnv` doesn't include them. It fails for a name that is bound twice, when it is called from an `onEvaluationEnd` callback, when no resource graph is being collected, and for a Worker from another resource graph.
  - A `@declaration` mark takes an `entryOption` clause, which names the option whose value must be the module's `entry` export.
  - `@notation/resource` exports `evaluationEnded()`, which is `true` once the collection has started to run its `onEvaluationEnd` callbacks, and `captureCallSiteLazily()`.
  - The build reads the name of a default-exported declaration, such as `export default function greeting() {}`. The infra build of a declaration module keeps such a function or class when the declaration uses it, where it dropped it before. The check for type-only exports counts the name as a value.

### Patch Changes

- Updated dependencies [cf72708]
  - @notation/resource@0.25.0
  - @notation/core@0.25.0

## 0.24.1

### Patch Changes

- Updated dependencies [02ee5cd]
  - @notation/core@0.24.1

## 0.24.0

### Patch Changes

- Updated dependencies [cfd0daf]
- Updated dependencies [cfd0daf]
  - @notation/core@0.24.0

## 0.23.0

### Patch Changes

- Updated dependencies [d1b66f5]
  - @notation/core@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [524adee]
  - @notation/core@0.22.0

## 0.21.0

### Patch Changes

- @notation/core@0.21.0

## 0.20.0

### Patch Changes

- Updated dependencies [a9e3fe4]
  - @notation/core@0.20.0

## 0.19.0

### Patch Changes

- Updated dependencies [19036ae]
  - @notation/core@0.19.0

## 0.18.0

### Patch Changes

- @notation/core@0.18.0

## 0.17.0

### Minor Changes

- ce76cd5: The compiler is built on Rolldown, in place of esbuild (RFC 0015). `@notation/esbuild-plugins` is replaced by `@notation/build`.

  - The builds find declaration functions by JSDoc marks in the packages that export them. `@declaration` marks a function that declares a function resource, such as `$lambda`, with the options that each build keeps. `@resource` marks a resource function, such as `queue`. `@resource runtime: schema` lists the options of the resource that a function reads. `@resource runtime:` with no options means the resource becomes `{}` in the function. The builds follow imports, re-exports and `export *` to the module that has the mark.
  - A declaration is written `const name = $lambda({ ... })` at the top level of its module, with an object literal that has no spread or computed keys. Any other call fails the build with its location, and so does a module with more than one declaration. A function that the user marks `@declaration` can call a declaration function inside it.
  - The infra build runs a stripped copy of each declaration module that the infra entry reaches. The copy keeps the declaration and the top-level statements that it uses. The handler, SDK clients, top-level `await`, logging and side-effect imports are removed. The declaration is wrapped in `__notation_declaredIn(...)`, which records the module's path, relative to the project root, and the name of its binding. The build fails if the module doesn't export `handler`, or if another module imports a name that the copy doesn't keep.
  - The runtime build bundles each declaration module to `dist/<module path>/index.mjs`, from a generated entry that re-exports `handler`. The declaration keeps only the options that the function uses: `id`, `event`, and the names of `env` without their values. An import whose uses the strip removed is removed too, so the bundle doesn't load the module it imports from, with or without `verbatimModuleSyntax`. Infra modules are marked free of side effects, so the bundler drops them when another module imports them. The build fails if a kept option refers to an infra module, or if an infra module or an infra function from a package, such as `queue()`, is still in the bundle. The error names the import chain from the function's module, and each use.
  - A resource from an infra module that a kept option names, such as `ordersQueue` in `sqs.bind(ordersQueue)`, becomes an object of the resource's runtime options in the runtime build: `sqs.bind({ schema: Order })`. Each option is imported from where infra imports it, which must be a shared module, a package, or a file that no glob matches and that calls no resource function at its top level. Each option must be a name that infra imports by name or as a default import, and not a member such as `schemas.Order` or an expression such as `Order.extend({ ... })`. The build fails if the resource is not a call to a resource function with an object literal, if the literal has a spread in place of a runtime option, written as a top-level const or in an object literal. The build can't tell a resource that a helper makes from a plain value, such as a schema, so the error says to declare a resource with a call to its resource function, and to move a plain value to a shared module. A resource marked with a bare `@resource` is not replaced, and gets the error for an infra value.
  - The strip follows `export default queue({ ... })` to the resource, and stops at an `export *` that leads back to a module it has visited. A resource that a `let` holds fails the build with the error for an infra value. A const of the function's module that holds a resource, such as `const local = ordersQueue`, fails the build with an error that says to pass the resource directly. A name that a local binding shadows, such as `q` in `(q) => sqs.bind(q)`, is left as it is. Added imports go after a hashbang line.
  - Packages stay external in the infra bundle, as before. Imports through tsconfig `paths` are bundled.
  - `compileInfra()` returns the declaration modules, as `{ path, binding, entry }`.

- d93d65a: Deploy now includes runtime modules that infra doesn't import. The infra build reads each file that `files.runtime` in `notation.config.ts` matches. The infra bundle imports the entry first, and then each of these files that calls a declaration function, such as `$lambda`. A file without a declaration is not imported.

  - In watch mode, the base directory of each `files.runtime` glob is watched, or its nearest existing parent, so a new runtime file is deployed without a restart.
  - The scan and the infra watcher skip `dist/`, `node_modules/` and dot-directories at any depth.
  - A file in the globs that can't be parsed fails the build, and the error names the file.

- 9d669fc: Each module's kind comes from globs in `files` in `notation.config.ts`. The kinds are `infra`, `runtime` and `shared`. The defaults are `infra/**`, `runtime/**` and `shared/**`, and each key replaces only its own default. A `!` glob excludes files from a kind. A glob that ends in `/` matches the files in that folder. A glob with no `*`, `?`, `[` or `{`, such as `"infra"`, matches that path and the files under it.

  ```ts
  export default defineConfig({
    app: "todos",
    entry: "infra/index.ts",
    files: { runtime: ["runtime/**", "jobs/*.ts"], shared: ["lib/**"] },
  });
  ```

  - **An infra module never runs in a function.** The runtime build leaves out every file that `files.infra` matches, even one that calls no resource function. A function that uses any value from such a file fails the build, even a plain constant. The error says to move the value to a shared module. Code that the function needs belongs in a shared module, or in a file that no glob matches.
  - **A setup module under `infra/` doesn't run in the function.** For example, `infra/setup.ts` sets a global, and a runtime module imports it with `import "../infra/setup"`. The runtime build leaves `infra/setup.ts` out, even though it calls no resource function, and the build doesn't fail. Move code that the function needs to a shared module, or to a file that no glob matches.
  - **Projects with infra outside `infra/` need `files.infra`.** Only `files.infra` makes a project file infra. A file that it doesn't match keeps its top-level code in the function, so if the file calls a resource function at its top level, such as `export const dlq = queue(...)` in `src/queues.ts`, a function that imports it fails the build. The error names the file and says to add it to `files.infra`, or, if the file holds a declaration, to move the call to an infra module. A kept option of a declaration that refers to a value from such a file, such as `event: () => sqs.bind(dlq)`, fails the build at the option's line. That error says to move a plain value that the option uses to a shared module, or to a file that no glob matches.
  - **A package file is infra only if `files.infra` matches it.** Package files are files outside the root, which include workspace packages, and files in folders below the root with a named `package.json`. `files.infra` can match only files below the root, so a workspace package outside the root is never infra. If the function imports a package file that calls a resource function at its top level, the bundle keeps the file and the build fails, unless the nearest `package.json` sets `"sideEffects": false` and the function uses no value from the file. For a file outside `node_modules`, the error says to set `"sideEffects": false` if the function uses no value from the file. If it does, the error says to read infra values through the declaration's `env()`, and to move a plain value that the function needs to a file that doesn't call a resource function. A file in `node_modules` gets no advice. A kept option that refers to a value from such a file fails at the option's line.
  - A shared module that either build includes fails the build if it declares a function, imports a resource function, or imports an infra or runtime module, directly or through modules that aren't infra or runtime. An import counts if the module uses it as a value, including as a JSX tag such as `<Comp />`. The error names the chain of imports with the position of each import. Projects with a `shared/` folder are checked by default.
  - A file that two kinds match fails the build, even if nothing imports it. The error names the file and both globs, and says which glob is a default. For example, `files: { infra: ["**/*.ts"] }` conflicts with the default `files.runtime`.
  - A declaration, such as `$lambda`, in an infra or shared module fails the build. A declaration in a file that no glob matches still works when infra imports it.
  - Errors that name an infra module say why it is infra, such as `infra/orders.ts, an infra module (files.infra: "infra/**", the default)`. Errors quote a glob as the config writes it.
  - `@notation/core` adds `NotationConfig.files`, `Build.files`, `ModuleFiles`, `ModuleGlobs`, `ModuleKind`, `moduleKinds`, `defaultModuleGlobs` and `resolveModuleGlobs()`.

- 121442b: Notation identifies a deployment by its app and its stage (RFC 0005). You can deploy one codebase to several stages.

  A project needs a `notation.config.ts`:

  ```ts
  import { defineConfig } from "@notation/core/config";

  export default defineConfig({
    app: "my-app",
    entry: "infra/api.ts",
    defaultStage: "dev",
  });
  ```

  - The app and stage names have 1 to 32 characters from `a-z`, `0-9` and `-`. They can't start or end with `-`, or contain `--`.
  - CLI commands take no entry path: `notation deploy --stage prod`.
  - Without `--stage`, a command uses `defaultStage`. If neither is set, the command fails.
  - `--config <path>` chooses a config file. Use one config for each entry point.
  - `watch` exits when the config file changes.
  - `--execution-id` reads the stage from the execution, so `notation deploy --execution-id <id>` resumes a deploy to any stage. The command prints this resume command with the execution ID.
  - The state key is `<app>:<stage>`.
  - AWS names are `<app>--<stage>--<id>`, such as `my-app--prod--todos-getTodos`. If a name is longer than AWS allows, Notation cuts it and ends it with an 8-character hash. Notation does not change a name that you set directly on an `@notation/aws/resources` resource, such as `QueueName`.
  - Lambda IDs can have up to 64 characters, up from 59.

  API changes:

  - `deployApp`, `planApp` and `destroyApp` take `deployment: { app, stage, entryPoint }` in place of `entryPoint`.
  - `NodeDurableRuntime` takes `deployment: { app, stage }` in place of `deploymentId`.
  - `loadProject()` returns `{ config }`. `setConfigFile(path)` chooses the config file, `configPath()` returns it, and `projectRoot()` returns its directory.
  - `resolveDeployment`, `resolveDeploymentIdentity` and `resolveEntryPoint` resolve a deployment from a loaded project. `resolveDeploymentId` returns its state key.
  - `readExecutionDeployment(executionId)` returns the app and stage saved with an execution. `resolveDeployment(project, { execution })` takes the stage from it. `parseDeploymentId` reads a state key back into its app and stage.
  - `collectResourceGraph(evaluate, { scope })` and `getResourceGraph(entryPoint, scope?)` take the app and stage. `physicalName` and `scopedPhysicalName` in `@notation/resource` build the AWS names.

- f490162: The compiler can build Cloudflare Workers and Durable Object namespaces, for a provider package to declare with `$worker` and `$durableObject`.

  - A `@declaration` mark without `entry:` gets no runtime bundle. `compileInfra()` returns such a module with no `entry`. Before, the entry defaulted to `handler`, so a project's own wrapper marked `@declaration` without `entry:` now gets no bundle, and no error. Add `entry: handler` to the mark. An empty `entry:` clause fails the build.
  - The infra strip doesn't follow the names in `runtime:` options. A Durable Object class that `class: Counter` names, and its imports such as `cloudflare:workers`, are left out of the infra build.
  - A `runtime:` option whose value is a name that the module declares or imports, such as `class: Counter`, becomes a function with that name in the infra build, so the declaration can read `config.class.name`. The name is the local name at the call site. Any other value, including a class expression, a method and a global such as `undefined`, becomes a function whose name is `""`. A method option, such as `class() {}`, no longer gives invalid code.
  - The infra build strips each runtime module that has no declaration, as it strips declaration modules. The copy keeps the exports that code that runs at deploy uses, and the statements that they need, across modules. Its other top-level code, including side effects, doesn't run at deploy. Before, such a module ran whole at deploy.
  - A `cloudflare:` import, such as `cloudflare:workers`, that kept code doesn't use is removed. Code that runs at deploy and uses a name from a `cloudflare:` module fails the build, with the file, the name and the module that imports it, such as a declaration with `label: Counter.name`. Before, the build warned, and the infra bundle failed when deploy imported it. A static `cloudflare:` import that is still in the infra bundle, such as `export * from "cloudflare:workers"` in an infra module, fails the build and names the importing file. A dynamic `import()` of a `cloudflare:` module builds without a warning.
  - `infraPlugin()` takes `entryPoint`, the infra entry, which the strip of runtime modules starts from.
  - The mark clause `platform: workerd` builds the runtime bundle for workerd: Rolldown's `neutral` platform, wrangler's conditions and `NODE_ENV` defines, and `cloudflare:` and `node:` imports left external. A bare Node built-in, such as `events`, is imported as its `node:` module, even when an installed package, such as a polyfill, has the same name. A `require()` of a built-in, as in a CommonJS package, gets a module that imports the `node:` module, as wrangler does. The bundle re-exports the module's other value exports besides the entry, such as Durable Object classes, and not the declaration or types. `compileInfra()` returns the module with `platform`.
  - workerd doesn't start a Worker whose module exports a primitive, `null`, `undefined` or a module namespace object. The build fails, with the file and line, for an exported `const` with a primitive initialiser, and for `export * as ns from`, in a `platform: workerd` module.
  - For a `platform: workerd` declaration, the `declaredIn` record also holds `exports` and `starExports`, so the provider can check at plan time that the Worker exports each bound class under its name. `declaredIn()` takes them as a fourth argument, `moduleExports`.
  - The runtime build marks each declaration call `/*#__PURE__*/`, so the bundler drops a declaration that the bundle doesn't use. The runtime half of a declaration function must have no side effects.
  - In watch mode, a runtime bundle reads its module from disk when it builds, so a module that removes an export no longer logs a false build error before the infra rebuild restarts the runtime watcher. A module that loses its declaration, its entry or its entry export writes no bundle, and the last bundle stays.
  - `createRuntimeEntry` is no longer exported from `@notation/build`.
  - `@notation/build` exports `platformOf(name)`, which returns a platform's definition, the type `Platform` of that definition, and `PlatformName`, which is `"node" | "workerd"`. A definition holds a function that returns the runtime bundle's Rolldown options, whether the runtime entry re-exports the module's other exports, and the platform's check of export values. `ModuleAnalyses.fromDisk(file)` analyses a module from its current source on disk.
  - `DeclarationModule` is a union of its valid cases: no entry, an entry on Node, or an entry with `platform` and `exports`. The type of the `declaredIn` record, `DeclaredIn`, has both `exports` and `starExports` or neither. The record's runtime shape is the same.

### Patch Changes

- ae3d823: The packages are built with tsdown instead of tsup. The entry points and their types are at the same paths. Shared code sits in chunks with different names, and imports of Node built-ins keep their `node:` prefix. The `@notation/aws` entry points now share chunks instead of each bundling its own copy, so they share module state.
- 02c1fe4: The runtime build's bundle check now says that the function uses an infra module, or a resource function such as `queue()`, and names the file and line of each use. It used to say that the function's bundle includes it. The check reads the code before Rolldown's minify pass, so an unused call to an infra helper or to `queue()` fails the build even though the minify pass removes the call from the final bundle. The old wording was false in that case. The same builds pass and fail as before.

  The error for a resource function now lists only the uses of that function. It used to list the uses of every resource function in the bundle.

  For example:

  ```
  The function in runtime/orders.ts uses infra/orders.ts, an infra module (files.infra: "infra/**", the default): orderQueue at runtime/orders.ts:15:31. It imports infra/orders.ts through runtime/orders.ts → infra/orders.ts. The runtime build leaves infra out, so runtime code can't use it. Read infra values through the declaration's env(). Move a plain value that the function needs, such as a constant, to a shared module (files.shared).
  ```

- 46890c7: The build errors for a value that only exists at deploy now state the rule: the function can't use it, and why. They used to describe how the compiler builds the function. The same builds pass and fail as before.

  Each error says what can't be used, where, and why, and then what to move. For example, a function that reads a queue from a file with no kind:

  ```
  runtime/orders.ts:11:27: dlq can't be used in the `event` option of $lambda(), which the function uses, because it comes from lib/queues.ts, and loading lib/queues.ts calls queue(), which only runs at deploy. Read infra values in the function through the declaration's env(). Move a plain value that the option needs to a shared module (files.shared), or to a file that no glob matches and that doesn't call a resource function.
  ```

  It used to say:

  ```
  runtime/orders.ts:11:27: an option of $lambda that the function keeps refers to dlq, from lib/queues.ts. lib/queues.ts calls queue at its top level, so the function can't load it. The runtime build removes infra. Read infra values in the function through the declaration's env(). Move a plain value that a kept option uses to a shared module (files.shared), or to a file that no glob matches.
  ```

  The errors for a shared module and for a declaration in an infra or shared module have the same form. The error for an import of a runtime module's value at deploy no longer starts with `Illegal import:`.

- Updated dependencies [ae3d823]
- Updated dependencies [ce76cd5]
- Updated dependencies [d93d65a]
- Updated dependencies [9d669fc]
- Updated dependencies [35206ce]
- Updated dependencies [e4f4157]
- Updated dependencies [7eb8766]
- Updated dependencies [1cce9df]
- Updated dependencies [ce76cd5]
- Updated dependencies [3fefade]
- Updated dependencies [121442b]
- Updated dependencies [6cec012]
  - @notation/core@0.17.0

This package was `@notation/esbuild-plugins` until 0.16.0.

## 0.16.0

### Patch Changes

- Updated dependencies [19a9d2e]
- Updated dependencies [7d01d51]
  - @notation/core@0.16.0

## 0.15.0

### Minor Changes

- 16a0209: Lambda functions now need an explicit, name-safe `id`. Notation no longer derives one from the handler name and a hash of the code's file path.

  - `lambda()` requires `id`. It must be name-safe: 1 to 59 letters (`A-Z`, `a-z`), digits, hyphens or underscores. These are the characters AWS allows in Lambda function names, and 59 leaves room for the `-role` suffix in the 64-character IAM role name. TypeScript rejects string literals that break the rule and values typed as plain `string`. At runtime, `lambda()` throws an error that names the bad ID.
  - The `config` export of a `.fn.ts` file requires `id`. Each handler gets the ID `<id>-<handler>`, which must also be name-safe. Compilation fails if `id` is missing or the resulting ID isn't name-safe.
  - Declaring two Lambda functions with the same ID in one deployment throws. IDs that differ only in case also clash, because IAM role names ignore case.
  - `@notation/aws/lambda` exports `NameSafe`, `isNameSafe` and `LAMBDA_ID_MAX_LENGTH`, and `@notation/resource` exports `getActiveResourceCollection`.

- 4fe4451: Paths are now relative to the project root (the nearest directory with a package.json, starting from the working directory), not the working directory. This covers deployment IDs, Lambda IDs, build output, the state database and the files that file and zip resources read. You can run the CLI from any folder inside the project and get the same result.

  This is a breaking change. Deployment IDs used to be absolute paths, so Notation will not find the state of existing deployments. Destroy them before upgrading, or redeploy and delete the old resources by hand.

### Patch Changes

- Updated dependencies [425f8ba]
- Updated dependencies [b290eb1]
- Updated dependencies [4fe4451]
- Updated dependencies [7a90e6b]
- Updated dependencies [6943418]
  - @notation/core@0.15.0

## 0.14.0

### Patch Changes

- @notation/core@0.14.0

## 0.13.0

### Patch Changes

- Updated dependencies [b7119a8]
- Updated dependencies [f7e9186]
  - @notation/core@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies
  - @notation/core@0.12.0

## 0.11.1

### Patch Changes

- Hide large buffers from state file
- Updated dependencies
  - @notation/core@0.11.1

## 0.11.0

### Patch Changes

- @notation/core@0.11.0

## 0.10.0

### Minor Changes

- Fix package versions

### Patch Changes

- Updated dependencies
  - @notation/core@0.10.0

## 0.6.1

### Patch Changes

- Updated dependencies
  - @notation/core@0.6.1

## 0.6.0

### Minor Changes

- Support externally managed lambda modules

## 0.5.0

### Minor Changes

- 2a6fc59: Add optional JWT authorizer config to route resource

### Patch Changes

- Updated dependencies [2a6fc59]
  - @notation/core@0.6.0

## 0.4.2

### Patch Changes

- Updated dependencies
  - @notation/core@0.5.1

## 0.4.1

### Patch Changes

- Updated dependencies [5debdd1]
  - @notation/core@0.5.0

## 0.4.0

### Minor Changes

- Load infra in runtime modules

### Patch Changes

- Updated dependencies
  - @notation/core@0.4.1

## 0.3.2

### Patch Changes

- Updated dependencies
  - @notation/core@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies [b75f89b]
  - @notation/core@0.3.1

## 0.3.0

### Minor Changes

- Prepare for release

### Patch Changes

- Updated dependencies
  - @notation/core@0.3.0
