# Event Protocol

Notation Deploy uses newline-delimited JSON protocols across every machine-readable boundary in the Blood CLI. Separate channels carry deployment events on `stdout`, resource graph queries over `stdin` and `stdout`, TypeScript provider calls over child pipes, and Mermaid diagrams as compressed URL fragments.

## Output modes and stream separation

`choose_output()` in `main.blood` picks human-readable or JSON output for `plan`, `deploy`, `destroy`, and `state deploy`. `--json` and `--pretty` are mutually exclusive. When neither flag is supplied, a TTY `stdout` or a truthy `CI` variable (non-empty and neither `"false"` nor `"0"`) selects pretty output; otherwise the CLI selects JSON and prints a notice on `stderr`.

`Progress.Stdio(stream, reporting)` in `progress.blood` serializes all writes behind a mutex so concurrent tasks never interleave partial lines. When `stream` is `true`, `Event` records write to `stdout` via `write_out_or_broken_pipe()`, while `line()` and `building()` diagnostics route to `stderr`. Unlike streaming commands, `notation plan --json` prints a single [plan object](../reference/plan-schema.md) on `stdout`.

## Deployment event envelope

`Event` in `blood/packages/cli/progress.blood` encodes camelCase JSON with `version: 1`, `level` (`"info"`, `"warn"`, or `"error"`), `event`, and omitted-when-empty optional fields:

| Event | Key fields |
| :--- | :--- |
| `reconciler.operation.lifecycle` | `resourceId`, `resourceType`, `operation`, `status`, `reason`, `replacedDependency`, `errorMessage`, `credential` |
| `reconciler.deploy.decision` | `resourceId`, `resourceType`, `decision`, `placeholder`, `replaceFields`, `replaceOrder` |
| `reconciler.drift.detected` | `resourceId`, `resourceType`, `diff` |
| `reconciler.orphan-deletion.skipped` | `resourceId`, `resourceType`, `reason`, `workflow`, `keptDependencies` |
| `reconciler.create.repeated` | `resourceId`, `resourceType` |
| `reconciler.source.warning` | `resourceId`, `resourceType`, `message` |
| `reconciler.read.invalid-value` | `resourceId`, `field`, `issues` |
| `reconciler.provider.load-failed` | `provider`, `errorMessage` |
| `reconciler.source.notice` | `message` |

`operation()` and `decision()` emit lifecycle and decision events, while `engine.blood`, `jobs.blood`, `create.blood`, and `credentials.blood` emit drift, skipped orphan, repeated create, and source warning events. `Progress.Stdio` also renders `reconciler.read.invalid-value`, `reconciler.provider.load-failed`, and `reconciler.source.notice` when forwarded from a TypeScript provider subprocess.

In pretty mode, `pretty_event()` suppresses `decision: "noop"` and `status: "error"` lifecycle lines. A decision precedes the result of its write, so consumers should correlate concurrent events by `resourceId` and `operation` and treat any stream ending without exit code `0` as incomplete.

## Graph server protocol

`serve_graph()` in `blood/packages/cli/graph.blood` writes one initial `Graph` line describing the app and then answers one JSON request per line on `stdin`:

```mermaid [graph server message flow]
sequenceDiagram
  participant HOST as Caller
  participant CLI as serve_graph()
  CLI-->>HOST: Initial Graph JSON (empty params, public state)
  loop One JSON line per request
    HOST->>CLI: {"id": ..., "outputs": ..., "evaluation": ...}
    CLI-->>HOST: {"params": ..., "config"?: ...}
    HOST->>CLI: {"id": ..., "check": ..., "partial": ...}
    CLI-->>HOST: {} or {"error": "..."}
    HOST->>CLI: {"id": ..., "write": "expected-hash"}
    CLI-->>HOST: {"params": ...} or {"error": "..."}
  end
```

`public_graph()` omits the state token source and function bodies, emitting `app`, `stage`, optional `stateless`, public `state` (`name` and `url` only), and resource descriptors (`id`, `type`, `group`, empty `params`, `dependsOn`, `fixedDependencies`, `stateTarget`). Stateless apps exit immediately after printing the initial line.

`graph_answer()` handles three request shapes:

| Request kind | Behavior |
| :--- | :--- |
| Evaluate parameters | Reads `id`, `outputs`, and `evaluation`, returning `params` plus `config` on apply |
| Validate parameters | Reads `id`, `check`, and `partial`, running schema checks and deferred app validators |
| Write file artifact | Reads `id` and `write`, verifying the expected hash before writing the generated file |

Each request is decoded into `GraphRequest` (`blood/packages/cli/graph.blood`):

```blood [blood/packages/cli/graph.blood]
@derive(std.Json)
priv struct GraphRequest {
    priv id: str
    priv outputs: Option<Map<str, Map<str, std.json.Value>>> = .None
    priv evaluation: Evaluation = Evaluation { apply: false }
    priv check: Option<Map<str, std.json.Value>> = .None
    priv partial: bool = false
    priv write: Option<str> = .None
}
```

`StdinLineReader` bounds each request line to `128 * 1024 * 1024` bytes. `graph_answer()` converts values through `to_durable()` and `from_durable()`, rejects unstable output reads from cycle placeholders, and fails `apply` requests when any `$unknown` marker remains. Recoverable errors return `{ "error": "..." }` so the caller can continue with fresh requests. See [notation graph](../cli/graph.md) for an interactive shell example; the TypeScript counterpart is `packages/core/src/orchestrator/serve-graph.ts`.

## Subprocess bridges

`front_end.blood` and `providers.blood` spawn `node_modules/.bin/notation` using `protocol_pipes()`, which captures `stdout` strictly for JSON messages and inherits `stderr` so diagnostics stream immediately. `ask_reporting()` loops over `read_line()` and forwards any `{ "notice": <Event> }` lines to `Progress.event()` before returning the final response, handling multiple notices delivered in one pipe read. A provider operation can also answer `{ "confirm": <id> }` before a request that changes the provider. `run_operation()` then confirms the lock and sends `{ "op": "resume", "id": <id> }`, with `lost` if another run has the lock.

| Subprocess command | Purpose |
| :--- | :--- |
| `graph --config ... --providers plan\|apply` | Hosts a TypeScript app and its providers for `FrontEnd.TypeScript` |
| `graph --blood-manifest --providers plan\|apply` | Loads installed TypeScript providers for `FrontEnd.Extended` |
| `graph --blood-stateless` | Steps through installed stateless drivers. Blood answers requests to read, load or write built-in credentials |
| `graph --files` | Builds JavaScript bundles and inspects external Worker exports |
| `<cmd> --blood-manifest` | Delegates reconciliation to the TypeScript engine on `--engine typescript` |
| `state access` | Sends a TypeScript project’s address and token through a pipe. Refuses terminal output |
| `dashboard --blood-state` | Serves the local state dashboard UI and SSE stream |

When sending a Blood manifest to the TypeScript engine via `run_typescript()` in `typescript.blood`, the CLI writes `provider_graph(wanted)` to `stdin` and inherits both `stdout` and `stderr`. For a deploy that includes a ZIP it also passes `--blood-cli` so the TypeScript engine can invoke the [Blood packager](./bundle-cache.md#deterministic-archives-and-file-resources).

## Diagram export

`viz.blood` builds the `notation viz` Mermaid diagram with positional node IDs (`r0`, `r1`, ...) and group IDs (`g0`, `g1`, ...) derived from `group.parents` so resource IDs containing slashes, spaces, or braces never break diagram syntax. `label()` escapes `#` first (`#35;`) before `"`, `` ` ``, `<`, and `>`. `diagram_url()` encodes `{ code, mermaid, autoSync, updateDiagram }` as JSON, compresses it with zlib level 9 (`deflate_zlib_level`), and appends the unpadded URL-safe base64 result to `https://mermaid.live/view#pako:`.
