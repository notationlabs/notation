# Build Artifacts

Notation Deploy makes two separate artifact decisions in Blood. First, the compiler decides whether to rebuild an output on disk. Second, the engine checks whether the resulting bytes require a cloud provider update. Separate binary paths, deterministic packaging, and SHA-256 verification keep previews, `--no-compile` deploys, and delegated TypeScript bundles consistent.

## Infrastructure binaries and build artifacts

`build.blood` and `worker.blood` write compiled outputs under `.notation/` using separate paths for previews and deployable builds:

| Path | Purpose |
| :--- | :--- |
| `.notation/inspect.bin` | Declaration executable built under `.Inspect` for preview commands |
| `.notation/build/infra.bin` | Declaration executable built under `.Compile` and reused by `--no-compile` |
| `.notation/build/linux-cc` | Linker wrapper redirecting Lambda links through `zig cc` |
| `.notation/build/<id>/bootstrap` | Compiled `aarch64-unknown-linux-gnu` Lambda binary |
| `.notation/build/<id>.zip` | Deterministic archive containing `bootstrap` |
| `.notation/build/<owner>.wasm` | Compiled `wasm32-unknown-unknown` Worker module |
| `.notation/build/<owner>.modules.json` | Base64 module list pairing `index.mjs` and `handler.wasm` |

`built_manifest()` selects the binary path with `infra_program(mode)` so running a preview never overwrites the binary targeted by `--no-compile`. Even in `.Reuse` mode, `built_manifest()` still executes `infra.bin` with `NOTATION_STAGE=<stage>` so stage-dependent app configuration and provider settings stay accurate.

For deferred validation, `check_inputs()` in `check.blood` re-executes the same `infra_program(mode)` with `NOTATION_CHECK=1` and pipes a JSON `CheckInput` on `stdin`. This runs app-side validators and `map` callbacks without creating another artifact.

## Code attachment and hash verification

`attach_code()` in `build.blood` runs on both fresh compiles and `--no-compile` invocations to bind on-disk artifacts to resource parameters:

- **Durable Objects** – Skipped because their code lives inside the host Worker's `.modules.json` file.
- **Workers** – Computes the hex SHA-256 of `.notation/build/<owner>.modules.json` and writes `FileParams` (`filePath`, `sourceSha256`) onto `worker:<id>:code`.
- **Lambdas** – Computes the hex SHA-256 of `.notation/build/<id>/bootstrap` and writes `ZipParams` (`sourceFilePath`, `sourceSha256`, `filePath`) onto `std:lambda:<id>:zip`.

A missing required artifact fails the command immediately rather than falling back to stale state.

```blood [blood/packages/cli/build.blood]
@derive(std.Json)
@std.Json(rename_all: "camelCase")
priv struct ZipParams {
    priv source_file_path: str
    priv source_sha256: str
    priv file_path: str
}
```

Worker code uses `FileParams` from `worker.blood` with `file_path` and `source_sha256`. Both structs serialize to camelCase so they match `std/fs/File` and `std/fs/Zip` state records produced by TypeScript.

## Deterministic archives and file resources

`files.blood` handles hashing, archiving, drift reads, and cleanup for file-backed resources:

- **Plain `std/fs/File` resources** – `build_inputs()` computes the hex SHA-256 directly from disk when `sourceSha256` is absent. `read_file()` re-hashes on read and fails if the input file changed after deployment started.
- **Container images** – `build_inputs()` computes `Tag` through `notation.cloudflare.container_image.tag()`.
- **Blood Lambda archives** – `write_blood_file()` verifies `sourceSha256` against `.notation/build/<id>/bootstrap`, rejects paths outside `.notation/build/` or containing `..`, sets the file mtime with `touch -t 198001010000`, removes any existing zip, and packs `bootstrap` using `zip -X -q -j` to preserve the executable bit without timestamp drift.
- **Provider hashes and cleanup** – `read_file()` returns base64 `fileSha256` matching cloud `CodeSha256` fields. `delete_file()` removes only generated zips and `dist/.bundles/<id>` directories whose current on-disk hash still matches state outputs, preserving plain input files and newer builds.

## Delegated bundles and TypeScript cache

When `needs_builder()` matches a `build/bundle/Bundle` or a `std/fs/Zip` with `sourceFilePath`, `build_inputs()` delegates packaging to the TypeScript CLI:

```mermaid [delegated bundle build flow]
flowchart TD
  RES["Bundle or std/fs/Zip"] --> IN["build_inputs() spawns notation graph --files"]
  IN --> CACHE["TypeScript cache (dist/.bundles/id/inputs.json)"]
  CACHE --> PARAMS["Returns resolved params and exports"]
  PARAMS --> FB["Stores FileBuild on Resource"]
  FB --> WRITE["Apply calls write_blood_file() with expected hash"]
```

During `write_blood_file()`, Blood sends `{ id, type, write: <expected hash>, params }` back to `notation graph --files`. `file_request()` extracts `FileSha256` for `build/bundle/Bundle` and `sourceSha256` for `std/fs/Zip`, so the packager rejects any output that no longer matches the planned hash.

On the TypeScript side, `packages/build/src/bundle/cache.ts` stores `dist/.bundles/<id>/inputs.json` covering the entry, platform, sorted virtual modules, resolved Rolldown options, project `files` globs, and tool versions. A cache hit requires matching key, unchanged input file hashes, and an artifact matching `fileSha256`. Builds whose inputs changed mid-compile are marked unsettled and skip writing `inputs.json` (see [TypeScript Bundle Cache](../../../docs/internals/bundle-cache.md)).

| Resource type | Hash key sent on write |
| :--- | :--- |
| `build/bundle/Bundle` | `FileSha256` |
| `std/fs/Zip` | `sourceSha256` |

`FileBuild` keeps only the packager executable path (`client`) and original declaration `inputs` so virtual module source text stays out of persisted `params`.

## Diagnosing repeated updates

When an unchanged function keeps triggering updates, check these five points in order:

- Compare the file resource's base64 `fileSha256` against the consumer's `CodeSha256` in plan output.
- Verify the relative `filePath` and `sourceFilePath` entries if the project moved directories.
- Check whether `index.mjs` inside `.modules.json` changed even when `handler.wasm` stayed identical.
- Inspect `dist/.bundles/<id>/inputs.json` for external bundles to see which input hash or tool version shifted.
- Check the replacement fields in [Plan Schema](../reference/plan-schema.md) before attributing a replace to artifact bytes.
