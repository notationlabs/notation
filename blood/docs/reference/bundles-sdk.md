# Bundles SDK

Notation Deploy exposes artifact resources (`build/bundle/Bundle`, `std/fs/File`, and `std/fs/Zip`) sharing the `{ filePath, fileSha256 }` output contract for compute targets such as AWS Lambda and Cloudflare Workers. Native Blood handlers compile separately into `.notation/build/`.

## Bundle constructor

Declare a compiled JavaScript or TypeScript bundle with `notation.bundle(options)` inside a function with `needs { notation.Infra }`:

```blood [blood/packages/notation/files.blood]
@derive(std.Json, Copy, Eq)
@std.Json(rename_all: "camelCase")
pub enum Platform {
    Node
    Workerd
}

@derive(std.Json)
pub struct BundleOptions {
    pub id: str
    pub platform: Platform
    pub entry: str
    pub modules: Map<str, str> = Map.new()
}

@derive(Copy)
pub struct Bundle {
    pub id: Id
    pub platform: Platform
}
```

`notation.bundle` validates `id` with `notation.checked_id` (`1` to `64` ASCII letters, digits, hyphens, or underscores), declares a `build/bundle/Bundle` resource with ID `build:bundle:<id>`, and returns a `Copy` `notation.Bundle` handle. Calling `bundle.resource()` returns `"bundle:<id>"`.

| Field | Description |
| :--- | :--- |
| `id` | Identifier matching `1` to `64` letters, digits, hyphens, or underscores |
| `platform` | Target runtime `.Node` or `.Workerd` |
| `entry` | App-relative path, absolute path, or key in `modules` |
| `modules` | Map of virtual module source strings keyed by bare specifier |

## Virtual modules

Keys in `modules` must be bare specifiers (they cannot start with `.` or `/`). Specifiers ending in `.ts` or `.tsx` are parsed as TypeScript; other specifiers are parsed as JavaScript.

```blood [infra/prices.blood]
let modules: Map<str, str> = Map.new()
modules.insert("virtual:prices.ts", "export async function handler() { return 350 }")
let code = notation.bundle(
    id: "prices",
    platform: .Node,
    entry: "virtual:prices.ts",
    modules: modules,
)
let _ = notation.aws.lambda(id: "lookup", code: .Bundle(code))
```

Building `build/bundle/Bundle` resources uses the installed TypeScript `@notation/build` packager and input cache, even when the project contains no TypeScript files on disk. An entry file on disk can also import virtual specifiers defined in `modules`.

## Bundle outputs

The packager writes artifacts under `dist/.bundles/<id>/` and exposes `filePath` and `fileSha256`:

| Platform | Output artifact |
| :--- | :--- |
| `.Node` | `dist/.bundles/<id>/index.zip` containing `index.mjs` |
| `.Workerd` | `dist/.bundles/<id>/index.mjs` |

Pass the same `notation.Bundle` handle to multiple functions that share the same platform and code. A changed `fileSha256` triggers code updates on every consuming Lambda or Worker.

## File artifacts

Use `notation.file` and `notation.zip` to declare prebuilt files or single-file archives with an optional `notation.Group`:

```blood [blood/packages/notation/files.blood]
pub fn file(id: str, path: str, group: Option<Group> = .None) needs { Infra }
pub fn zip(id: str, source: str, group: Option<Group> = .None) needs { Infra }
```

| Declaration | Resource type |
| :--- | :--- |
| `notation.file(id, path, group)` | `std/fs/File` |
| `notation.zip(id, source, group)` | `std/fs/Zip` |
| `notation.bundle(options)` | `build/bundle/Bundle` |

`notation.file` tracks `filePath` relative to the app directory without creating or deleting the file on disk. `notation.zip` packages `sourceFilePath` into a deterministic archive at `<sourceFilePath>.zip`.

## Compute target bindings

Pass external bundles, files, or archives into `notation.aws.lambda` (or `notation.aws.lambda_for<E>`) and `notation.cloudflare.worker`:

### AWS Lambda

```blood [blood/packages/notation/aws/external.blood]
pub enum LambdaCode {
    File(str)
    Zip(str)
    Bundle(notation.Bundle)
}

pub struct ExternalLambda {
    pub id: str
    pub code: LambdaCode
    pub handler: str = "handler"
    pub runtime: str = "nodejs22.x"
    pub timeout: Option<u64> = .None
    pub memory: Option<u64> = .None
    pub concurrency: Option<u64> = .None
    pub env: Vec<(str, Variable)> = []
    pub policy: Vec<std.json.Value> = []
}
```

| Code variant | Behavior |
| :--- | :--- |
| `.File(path)` | Declares `std/fs/Zip` for `path` and sets handler to `<basename>.<handler>` |
| `.Zip(path)` | Declares `std/fs/File` for `path` and sets handler to `<basename>.<handler>` |
| `.Bundle(bundle)` | Requires `.Node` platform and sets handler to `index.<handler>` |

### Cloudflare Workers

```blood [blood/packages/notation/cloudflare/worker.blood]
pub enum WorkerCode {
    File(str)
    Bundle(notation.Bundle)
    Entrypoint
}
```

| Code variant | Behavior |
| :--- | :--- |
| `.File(path)` | Declares `std/fs/File` and uses `index.mjs` for `.modules.json` or the basename otherwise |
| `.Bundle(bundle)` | Requires `.Workerd` platform and sets `main_module` to `index.mjs` |
| `.Entrypoint` | Compiles Blood RPC methods and tail handlers without a fetch function |

`notation.cloudflare.worker` refuses setting `options.id` alongside its first `id` argument, and refuses passing `options.methods` with `.File` or `.Bundle`.

## Native Blood build artifacts

When compiling native Blood handlers via `notation compile`, `plan --live`, or `deploy --live`, the CLI writes binaries and manifests under `.notation/`:

| Artifact path | Contents |
| :--- | :--- |
| `.notation/inspect.bin` | Declaration binary built in inspect mode |
| `.notation/build/infra.bin` | Declaration binary built for compile, graph, plan, or deploy |
| `.notation/build/<id>/bootstrap` | Cross-compiled `aarch64-unknown-linux-gnu` Lambda executable |
| `.notation/build/<id>.zip` | Zip archive built for a Lambda bootstrap executable |
| `.notation/build/<owner>.modules.json` | Compiled Worker module bundle |
| `.notation/build/linux-cc` | Generated `zig cc` linker wrapper targeting `aarch64-linux-gnu.2.34` |

Inspect mode builds into `.notation/inspect.bin` so previews never overwrite the `.notation/build/infra.bin` artifact used by `--no-compile`. Both `compile` and `--no-compile` compute SHA-256 hashes from the files on disk when attaching `code` params to function resources.

Generated Lambda wrapper packages require the app's folder followed by `/.notation/*` to be listed under `members` in `workspace.blood`.
