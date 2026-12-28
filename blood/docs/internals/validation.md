# Validation

Notation Deploy validates resource definitions at the earliest stage that has concrete data: compile time, declaration, resolved planning, pre-apply mutation checks, and provider reads. Deferring checks on unresolved values prevents false failures on placeholders without weakening invariants once outputs arrive.

## Validation stages

```mermaid [Validation pipeline]
flowchart TD
  C["Compile time: service_id() and derive refusals"] --> D["Declaration: checked_id() / Infra.refuse() / connect()"]
  D --> P["Planning: validate_params() / check_names() / check_change()"]
  P --> A["Deferred checks: check_inputs() via NOTATION_CHECK=1"]
  A --> R["Provider read: check_records() / assert_outputs() / stable check"]
```

## Compile-time and declaration checks

Derives validate service attributes before any executable runs. `service_id()` in `blood/packages/notation/id.blood` fails with `std.meta.Refused` if the service lacks an `id` or violates `ID_RULE`. At runtime during declaration, `checked_id()` enforces `ID_RULE` (`1` to `64` ASCII letters, digits, hyphens, or underscores), while `resource_id()` accepts any `1` to `64` non-empty bytes so provider prefixes like `index:` pass unchanged.

Providers call `Infra.refuse(problem)` for invalid option combinations. At the end of `Infra.Program`, `connect()` and `missing_outputs()` in `blood/packages/notation/infra.blood` enforce graph-level invariants:

| Check | Failure condition |
| :--- | :--- |
| Stateless store | `stateless` is `true` and `state` is configured |
| Stateless resources | `writer`, `identity`, or `driver` used in a stateful app |
| External stateless type | Non-empty `provider` with empty `driver` in a stateless app |
| Worker identity | Stateless `WorkerScript` declared without `identity` |
| Inline secrets | `InitialSecret` or `GenerateSecret` used in a stateful app |
| Duplicate IDs | Same ID declared more than once outside an owned `parent:` prefix |
| Service offers | Unmatched `needs` path or offer kind mismatch |
| Worker bindings | Duplicate binding name or collision between `Bindings` and `Secrets` |
| State reference placement | `$state` placed inside a non-collected param or collected `base` |
| Derivation inputs | `$state` or `$credential` nested inside `$text` or `$derived` |
| Target existence | `$output` or `$state` referencing an undeclared resource ID |

`declared_twice()` suppresses duplicate errors for child resources whose ID begins with `"$other:"` for another duplicated ID, reporting only the owning root resource.

## Planning and pre-apply checks

`validate_params()` in `blood/packages/cli/plan.blood` checks resolved parameters for native resource types before planning and again during apply before generating names:

- `validate_secrets()` in `blood/packages/cli/credentials.blood` verifies credential markers appear only in allowed fields such as `WorkerScript.Secrets`, `R2Catalog.Token`, `SecretsStoreSecret.Value`, and `LambdaFunction.Environment.Variables`, skipping values that contain `$unknown`.
- `notation.cloudflare.kv_value.validate()` verifies KV text and JSON encodings when `Value` contains no `$unknown`.
- `validate_container()` in `blood/packages/cli/containers.blood` checks image repository names, registry auth, application names, `MaxInstances`, `Configuration`, and `Constraints`.

`check_names()` rejects any concrete user-supplied value for a parameter listed in `kind.names`.

`check_change()` enforces lifecycle constraints on updates and replacements:

| Guard | Condition |
| :--- | :--- |
| Keep policy | A known fixed param changed on a type that must never be replaced |
| Account move | Moving a protected Cloudflare resource to another account |
| Protected replacement | Destructive replace without both `--replace` and `--override-loss-protection` |
| Catalog token removal | Clearing a previously set `R2Catalog` API token during an update |
| Container network mode | Changing `Configuration` network mode without replacing the application |
| Durable Object namespaces | Dropping namespaces without explicit override flags |

On a partial placeholder pass (`partial` is `true` and decision is not replace), `check_change()` defers checks that depend on incomplete peer values until the second pass.

## Deferred app checks

`notation.check<T>(id, param)` in `blood/packages/notation/check.blood` appends `param` to `resource.checks` and keeps the typed `std.json.decode<T>` validator inside the compiled declaration binary.

`check_inputs()` in `blood/packages/cli/check.blood` runs after outputs resolve:

1. Skip any parameter whose resolved value contains `$unknown` or `~physicalName`.
2. Strip durable `$type` envelopes with `plain(value)` and pack `CheckInput`.
3. Call `ask_check()`, which spawns the declaration executable with `NOTATION_CHECK=1` and `NOTATION_STAGE`.
4. Read `CheckResult` from `stdout`; a non-empty `problem` fails with `Invalid <param> for <id>. <problem>`.

`FrontEnd.Blood.params` runs `check_inputs()` during planning (`!evaluation.apply`), and `apply()` in `blood/packages/cli/engine.blood` runs `FrontEnd.check()` again after `assign_names()` and again after replacement naming. TypeScript front ends and extended providers (`FrontEnd.TypeScript`, `FrontEnd.Extended`) forward `{ id, check, partial }` over stdio so schema checks run inside the Node graph process.

## Provider reads and diagnostics

Before planning, `check_records()` in `blood/packages/cli/plan.blood` verifies every credential output in state carries a valid marker. After a create or update, `finish_read()` in `blood/packages/cli/engine.blood` validates the returned observation:

- `assert_outputs()` requires every field listed in `kind.required` before clearing `needs_read`.
- For updates, `finish_read()` writes the observed outputs to state first, then fails if any `kind.stable` output changed from the recorded value so state matches the cloud.

A malformed provider response or transport error does not produce `Fault.NotFound`, so the engine never treats a failed read as a missing resource. Because `create()` saves the chosen key before `finish_read()` runs, [recovery](./recovery.md) can retry the read without creating a duplicate. Validation messages report only resource IDs, parameter names, and mismatch paths rather than printing secret or payload values.
