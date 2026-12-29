# Generated Programs

Notation Deploy generates target-specific Blood and JavaScript wrapper packages instead of rewriting handler ASTs. Handler derivers emit `<fn>.handle` once, and `blood/packages/cli/build.blood` and `blood/packages/cli/worker.blood` assemble thin entry-point packages that bind runtime services, host loops, and platform I/O.

## Target generation overview

`build_functions()` in `build.blood` splits `Manifest.functions` by target kind and writes temporary Blood packages under `.notation/`:

```mermaid [generated target pipeline]
flowchart TD
  MAN["Manifest.functions"] --> L["kind is Lambda"]
  MAN --> W["kind is Worker or DurableObject"]
  L --> L_SRC[".notation/lambda/id.blood"]
  L_SRC --> ZIG[".notation/build/linux-cc (zig cc)"]
  ZIG --> L_BIN[".notation/build/id/bootstrap"]
  W --> W_SRC[".notation/worker/worker.blood"]
  W_SRC --> WASM[".notation/build/owner.wasm"]
  W_SRC --> HOST_JS["Generated index.mjs"]
  WASM --> MODS[".notation/build/owner.modules.json"]
  HOST_JS --> MODS
```

Each generated package serves a distinct runtime target:

| Directory | Purpose |
| :--- | :--- |
| `.notation/lambda/` | Standalone Lambda executable wrappers compiled for `aarch64-unknown-linux-gnu` |
| `.notation/worker/` | WebAssembly `cdylib` package exporting Worker and Durable Object entry points |
| `.notation/sim/` | Local simulator runner created by `sim` using `notation.Sim.Program` |

The app's `workspace.blood` must list `<app>/.notation/*` under `members` so Blood resolves the generated packages alongside the app. `notation.host.clear_programs()` deletes all three directories before rebuilds, and `defer clear_sources()` removes them after `build_functions()` completes so stale wrappers cannot break later compiles.

## AWS Lambda wrappers

`build_functions()` generates `.notation/lambda/package.blood` depending on the app package and `notation`, plus one source file per `Lambda` function with hyphens in its ID replaced by underscores. `lambda_program()` wraps the handler in a runtime loop that provides the services declared in `function.needs`:

```blood [generated Lambda wrapper shape]
namespace shop_lambda.checkout

pub fn main() needs {
    std.sys.Env, std.sys.Net, std.sys.Stdio, std.sys.Process, std.sys.Clock
} {
    provide { notation.aws.Events.Lambda, notation.Lock.Unused, notation.aws.Client.Curl(notation.aws.settings()), notation.aws.Env.Live(["TABLE_NAME"]) } {
        while notation.aws.Events.next() is .Some(request) {
            notation.aws.Events.reply(shop.runtime.checkout.handle(request))
        }
    }
}
```

`lambda_program()` includes `notation.Lock.Unused` and `notation.aws.Client.Curl(notation.aws.settings())` only when the function needs a service other than `notation.aws.Env`. For `notation.aws.Env`, it collects valid variable names declared on the function, sorts them, and passes the list to `notation.aws.Env.Live(...)` so secret values come from the deployed Lambda environment rather than generated code. App services mount as `<need>.Live`.

Each executable compiles with `blood build <pkg>.<module>.main --target aarch64-unknown-linux-gnu -o .notation/build/<id>/bootstrap` and `BLOOD_CC` pointing at `.notation/build/linux-cc`. Because macOS lacks a Linux C library, the generated `linux-cc` wrapper detects link steps by `@*.rsp`, rewrites `--target=*` to `-target aarch64-linux-gnu.2.34`, strips `-Wl,--push-state`, `-Wl,--pop-state`, and `-Wl,-z,nopack-relative-relocs`, and invokes `zig cc`. Non-link calls pass straight through to `clang`.

## Cloudflare Workers and Durable Objects

`build_worker()` in `worker.blood` groups all `Worker` and `DurableObject` handlers that share the same hosting `function.resource` into one `<pkg>_worker` package under `.notation/worker/`.

It builds two synchronized outputs:

- **WebAssembly module (`worker.blood`)** – Declares `extern service Host` importing `read_input`, `reply`, and `binding_call`, provides `Environment` (`notation.cloudflare.Env`) and `Store` (`notation.cloudflare.Storage`) over `Host.invoke`, and emits one `@export("call_<n>")` entry point per handler method. It compiles with `blood build <pkg>_worker --target wasm32-unknown-unknown --emit cdylib` and linker flags `["--allow-undefined", "--export-memory"]`.
- **JavaScript host (`index.mjs`)** – Combines `WORKER_JS`, optional `OBJECT_JS` when Durable Objects are present, a default `WorkerEntrypoint` subclass for the Worker, and one `DurableObject` subclass (`object_<index>`, re-exported under `class_name`) per hosted namespace.

`js_method()` wires each handler kind onto the JavaScript class:

| Handler kind | JavaScript method |
| :--- | :--- |
| Fetch | `fetch` method forwarding the parsed HTTP call |
| Tail | `tail` method sending trace events as JSON body |
| RPC | Named async method checking argument count and passing `{ event: { args } }` |

`notation.cloudflare.worker_script.modules()` encodes `index.mjs` (`application/javascript+module`) and `handler.wasm` (`application/wasm`) as base64 entries inside `.notation/build/<owner>.modules.json`. Both modules contribute to the Worker's `CodeSha256`, so changing either the loader or the compiled WebAssembly triggers a version update.

## WebAssembly isolation and JSPI

Each invocation constructs a fresh `WebAssembly.Instance` with its own linear memory and pending `input` buffer, calls `wasm.__wasm_call_ctors()`, and runs the exported handler inside `WebAssembly.promising(...)`:

```mermaid [Worker call across JSPI boundary]
sequenceDiagram
  participant JS as index.mjs
  participant WASM as handler.wasm
  participant ENV as env / ctx.storage
  JS->>JS: Encode call JSON into input buffer
  JS->>WASM: WebAssembly.promising(call_n)(input.byteLength)
  WASM->>JS: read_input(ptr, len)
  JS-->>WASM: Copy call JSON & clear input
  WASM->>JS: WebAssembly.Suspending(binding_call)
  JS->>ENV: await invoke(env[key]) / storage(ctx)
  ENV-->>JS: Result string stored in input buffer
  JS-->>WASM: Resume stack with byteLength
  WASM->>JS: read_input(ptr, len)
  WASM->>JS: reply(ptr, len)
  JS-->>JS: Return Response or RPC JSON value
```

Wrapping `binding_call` in `WebAssembly.Suspending` suspends the Blood call stack during asynchronous KV, R2, fetch, RPC, dynamic Worker load, Durable Object storage, SQL, and container calls. The handler continues from the exact point after the binding call instead of replaying from the beginning and repeating prior writes.

`incoming()` enforces a 1 MiB (`1024 * 1024` byte) request body limit (returning HTTP `413` `RequestTooLarge`) and decodes UTF-8 strictly before falling back to base64. For RPC calls, any reply with status `>= 400` throws in JavaScript.

## Simulation target

`notation.Sim.Program` in `blood/packages/notation/sim.blood` drives local testing without generating Lambda or WebAssembly targets. It reads a `Call` JSON payload from `stdin`, maintains mutable `store` state so later reads observe earlier `Write` and `Delete` effects, records `Effect` variants (`Fetch`, `Respond`, `Read`, `Write`, `Delete`, `Send`, `Publish`), and caps nested worker calls at `16` callers and `100` total calls. Test the compiled target separately when debugging the Lambda runtime loop or `workerd` host bindings.
