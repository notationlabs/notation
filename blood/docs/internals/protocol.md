# Event Protocol

The Blood CLI writes deployment events to `stdout`, exchanges graph and provider messages over pipes and encodes Mermaid diagrams in URL fragments.

## Output modes and stream separation

`choose_output()` in `main.blood` selects the [output mode](../reference/cli-flags.md#output-mode-selection). `Progress.Stdio` serializes writes behind a mutex so concurrent tasks cannot interleave partial lines. In streaming mode, `event()` writes JSON lines to `stdout`, including warnings. `line()` sends diagnostics to `stderr`. Build progress always goes to `stderr`.

## Deployment event envelope

See the [event fields and types](../reference/cli-flags.md#ndjson-event-types) for the JSON encoding of `Event` in `blood/packages/cli/progress.blood`. The same stream carries native events and events forwarded from TypeScript providers.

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

`start_program()` in `node_program.blood` spawns `node_modules/.bin/notation` using `protocol_pipes()`, which captures `stdout` strictly for JSON messages and inherits `stderr` so diagnostics stream immediately.

The tasks of a deploy share the process and ask at the same time. `ask_program()` sends `{ "call": 7, "request": <request> }`. `serveRequests()` in TypeScript runs all calls at once and replies with `{ "call": 7, "answer": <answer> }` or `{ "call": 7, "error": <message> }`. A task that waits reads the pipe for a millisecond at a time, keeps replies to other tasks for them and forwards `{ "notice": <Event> }` lines to `Progress.event()`. Each call has its own outputs of the resources (`packages/core/src/orchestrator/request-outputs.ts`), because params functions and provider classes read them from shared objects.

A request without a number gets its reply before the next request is read, as in [notation graph](../cli/graph.md). `ask_in_turn()` uses this for stateless drivers, which ask questions of their own.

A provider operation can also answer `{ "confirm": <id> }` before a request that changes the provider. `run_operation()` then confirms the lock and sends `{ "op": "resume", "id": <id> }`, with `lost` if another run has the lock.

| Subprocess command | Purpose |
| :--- | :--- |
| `graph --config ... --providers plan\|apply` | Hosts a TypeScript app and its providers for `FrontEnd.TypeScript` |
| `graph --blood-manifest --providers plan\|apply` | Loads installed TypeScript providers for `FrontEnd.Extended` |
| `graph --blood-stateless` | Steps through installed stateless drivers. Blood answers requests to read, load or write built-in credentials |
| `graph --files` | Builds JavaScript bundles and inspects external Worker exports |
| `<cmd> --blood-manifest` | Delegates reconciliation to the TypeScript engine on `--engine typescript` |
| `aws-credentials` | Sends the credentials that the AWS SDK finds for a TypeScript app through a pipe. Refuses terminal output |
| `state access` | Sends a TypeScript project’s address and token through a pipe. Refuses terminal output |
| `dashboard --blood-state` | Serves the local state dashboard UI and SSE stream |

With `--providers`, a resource in the graph has a `customClass` if its type is built in and its class changes a member that an engine uses. `customClasses()` in `packages/core/src/orchestrator/custom-classes.ts` finds them, and `check_classes()` in `custom_classes.blood` refuses the app.

When sending a Blood manifest to the TypeScript engine via `run_typescript()` in `typescript.blood`, the CLI writes `provider_graph(wanted)` to `stdin` and inherits both `stdout` and `stderr`. For a deploy that includes a ZIP it also passes `--blood-cli` so the TypeScript engine can invoke the [Blood packager](./bundle-cache.md#deterministic-archives-and-file-resources).

## Diagram export

`viz.blood` builds the `notation viz` Mermaid diagram with positional node IDs (`r0`, `r1`, ...) and group IDs (`g0`, `g1`, ...) derived from `group.parents` so resource IDs containing slashes, spaces, or braces never break diagram syntax. `label()` escapes `#` first (`#35;`) before `"`, `` ` ``, `<`, and `>`. `diagram_url()` encodes `{ code, mermaid, autoSync, updateDiagram }` as JSON, compresses it with zlib level 9 (`deflate_zlib_level`), and appends the unpadded URL-safe base64 result to `https://mermaid.live/view#pako:`.
