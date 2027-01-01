# create-notation

## 0.5.1

### Patch Changes

- cda7995: Publish from GitHub Actions, with a provenance statement that links the packages to their source commit.

## 0.5.0

### Minor Changes

- 4710877: The starter has a `notation` script, which runs any command of the CLI installed in the project, such as `npm run notation -- plan --stage prod`.
- 7e5c71e: `create-notation` installs `@notation/resource`, so that a project can import `text` and the resource types with pnpm too.

### Patch Changes

- 8f049aa: With Bun, `create-notation` prints `bun run deploy` as the next step. It used to print `bun deploy`, a command that Bun reserves and refuses to run.
- d2d4593: The starter's Lambda function uses Lambda's default memory of 128 MB. The starter used to set `memory: 64`, which is below Lambda's minimum, so AWS refuses to create the function. In an existing project, delete `memory: 64` from `runtime/todos.ts`.
- ab14efa: With pnpm 11 and later, `create-notation` finishes without an error. It used to stop with `ERR_PNPM_IGNORED_BUILDS`, because pnpm needs a decision about esbuild's install script. The project now has a `pnpm-workspace.yaml` that tells pnpm not to run the script, which Notation doesn't need. Inside an existing pnpm workspace, `create-notation` doesn't add this file. If the install fails there, it names the file to change.

  When an install fails with any package manager, `create-notation` prints the command that finishes it, not a stack trace, and exits with code 1.

- 2198f6a: With pnpm, `create-notation` prints `pnpm run deploy` as the next step. It used to print `pnpm deploy`, which is a command of pnpm itself in pnpm 10 and older.

## 0.4.0

### Minor Changes

- 97b31eb: **Breaking change:** `notation.config.ts` now requires `state`. To keep using an existing local database, import `sqlite` from `@notation/core/config` and set `state: sqlite()`. Switching to a new store does not migrate deployment history. Notation will treat existing resources as new.

  `create-notation` now configures a managed Cloudflare store using `stateStore` from `@notation/cloudflare/services`. On first deploy, `notation deploy` finds or creates the store and offers to commit its verified URL. Run `notation state deploy` to provision the store before deploying the app or to upgrade the store independently. For a separately managed store, set `state: { url, token }` with a credential reference for `token`.

## 0.3.0

### Minor Changes

- ce76cd5: The starter's runtime module declares its Lambda with `$lambda` and exports `handler`. The starter's infra routes `/todos` to `() => lambda`. The declaration has `event: () => apiGateway.schema(null)`, as its requests have no body.
- 121442b: The starter app has a `notation.config.ts`, and its scripts no longer pass an entry path. The config's `app` is the project directory name in lowercase, with each run of other characters replaced by `-`. The starter depends on `@notation/core`, because the config imports `defineConfig` from it.

### Patch Changes

- ae3d823: The packages are built with tsdown instead of tsup. The entry points and their types are at the same paths. Shared code sits in chunks with different names, and imports of Node built-ins keep their `node:` prefix. The `@notation/aws` entry points now share chunks instead of each bundling its own copy, so they share module state.
- ce76cd5: Runtime modules are found by their declaration, such as `$lambda`, in the files that `files.runtime` in `notation.config.ts` matches. The default is `runtime/**`. This replaces the fixed `runtime/**/*.fn.ts` glob, so a runtime module's file name doesn't need a `.fn` ending. The starter's runtime module is `runtime/todos.ts`.
- 3fefade: `@notation/aws`, `@notation/std`, `@notation/resource` and `@notation/utils` declare `"sideEffects": false`. A bundler can now drop these packages from a Lambda bundle when the runtime code doesn't use them.

  `@notation/aws/resources` constructs each AWS SDK client when it is first used, not when the module loads. `@notation/aws/resources` and `@notation/std/resources` import the project path helpers from the new `@notation/core/paths` subpath, so they no longer load the deploy engine, esbuild, pino and yieldstar.

  The starter template sets `"types": ["node"]` and installs `@types/node`. It used to get the Node types through `@notation/core`.

## 0.2.1

### Patch Changes

- 16a0209: Lambda functions now need an explicit, name-safe `id`. Notation no longer derives one from the handler name and a hash of the code's file path.

  - `lambda()` requires `id`. It must be name-safe: 1 to 59 letters (`A-Z`, `a-z`), digits, hyphens or underscores. These are the characters AWS allows in Lambda function names, and 59 leaves room for the `-role` suffix in the 64-character IAM role name. TypeScript rejects string literals that break the rule and values typed as plain `string`. At runtime, `lambda()` throws an error that names the bad ID.
  - The `config` export of a `.fn.ts` file requires `id`. Each handler gets the ID `<id>-<handler>`, which must also be name-safe. Compilation fails if `id` is missing or the resulting ID isn't name-safe.
  - Declaring two Lambda functions with the same ID in one deployment throws. IDs that differ only in case also clash, because IAM role names ignore case.
  - `@notation/aws/lambda` exports `NameSafe`, `isNameSafe` and `LAMBDA_ID_MAX_LENGTH`, and `@notation/resource` exports `getActiveResourceCollection`.

## 0.2.0

### Minor Changes

- Fix package versions

## 0.1.0

### Minor Changes

- 2a6fc59: Add optional JWT authorizer config to route resource

## 0.0.5

### Patch Changes

- Fix updating std.zip resource

## 0.0.3

### Patch Changes

- Add hashbang

## 0.0.2

### Patch Changes

- 10a8133: Migrate project scaffolding to create-notation

## 0.0.1

### Patch Changes

- Create package
