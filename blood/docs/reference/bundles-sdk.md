# Bundles SDK

`notation.bundle` needs `notation.Infra` and returns a `notation.Bundle`. Its `resource()` method gives the ID `bundle:<id>`. Pass the handle to as many compatible functions as need the same artifact.

## notation.BundleOptions

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | `str` | 1 to 64 letters, digits, underscores or hyphens |
| `platform` | `notation.Platform` | `.Node` for Lambda or `.Workerd` for a Worker |
| `entry` | `str` | Absolute path, app-relative path or specifier in `modules` |
| `modules` | `Map<str, str>` | Source by import specifier, empty by default |

## Generate a module

Module keys cannot start with `.` or `/`. The bundler reads specifiers ending in `.ts` or `.tsx` as TypeScript and other generated modules as JavaScript.

```blood [infra/prices.blood]
let modules: Map<str, str> = Map.new()
modules.insert("virtual:prices.ts", "export async function handler() { return 350 }")
let code = notation.bundle(
    id: "prices", platform: .Node,
    entry: "virtual:prices.ts", modules: modules,
)
let _ = aws.lambda(id: "lookup", code: .Bundle(code))
```

The project needs the TypeScript packager even though this example has no TypeScript files on disk. An entry on disk can also import a generated module. See [Bundles](../authoring/bundles.md) for both targets.

## Outputs

The generated artifact lives under `dist/.bundles/<id>/`. The Node artifact is `index.zip` and the Worker module is `index.mjs`. The build resource supplies `filePath` and `fileSha256`. A changed hash lets the provider update the consumer's code.

| Declaration | Result |
| --- | --- |
| `notation.file(id, path)` | A `std/fs/File` for an existing file |
| `notation.zip(id, source)` | A `std/fs/Zip` for a single source file |
| `notation.bundle(...)` | A `build/bundle/Bundle` with dependency tracking |

The first two also accept an optional group. Higher-level `.File` and `.Zip` options already declare the file resources their handlers need. A native Blood handler goes through [the target compiler](../cli/compile.md).
