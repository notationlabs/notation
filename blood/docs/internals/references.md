# Resolving references

An output reference can appear several levels down inside an object, a list or a piece of joined text. Both graph collection and parameter resolution have to visit the same paths. Start with `references` in `blood/packages/notation/value.blood` and `resolve` in `blood/packages/cli/plan.blood`.

## Current outputs

During planning, the engine resolves a reference against the known instances. Creation leaves outputs pending. An update can preserve the key and the immutable fields while a provider recomputes other values. Unknown inputs propagate to the parts of the result that need them.

A TypeScript provider can return an `outputRef` from `deriveParams`. That keeps an unknown field separate from unrelated settings. For example, a Lambda can have a pending code hash and role while its package type is already known. Reading a missing output directly during derivation can instead make the whole derivation provisional.

## Derived values

The manifest carries the input to each `map` and the position of the callback in declaration order. The callback itself stays in the compiled app. `notation.all` groups its inputs in an ordered list. Either operation yields one unknown value while any input is pending.

For a known input, both engines run the compiled declaration program with `NOTATION_CHECK=1` and the chosen stage. They pass the request on standard input. `Infra.Program` matches the position and checks the original input expression before letting the callback run. `derived.blood` decodes the argument and rejects references in the result. An argument that fails to decode stops the operation.

On the TypeScript path, `packages/cli/src/blood.ts` builds the same expressions with `all` and `map` from `@notation/resource`. The TypeScript evaluator is synchronous, so the call to the compiled program is synchronous too. These callbacks should be short and have no side effects.

## Recorded outputs

`recorded.blood` builds a snapshot for every target that a state reference can read. The target must be in the manifest and the field must be stable for the lifetime of the instance.

| Recorded state | Snapshot |
| --- | --- |
| No instance or a create still in progress | No previous output |
| Completed read | The recorded outputs |
| A read is still required | An unread entry until that read finishes |

The target can depend on the reader. Apply therefore tries to finish these reads before walking the graph. A failed read blocks the consumers of that entry. An error that loses access to the store stops the deployment. Replacements leave the snapshot alone.

## A resource's own name

A reference to the resource's own generated name would otherwise introduce a cycle. It becomes a temporary `~physicalName` marker. Once the name is known, `fill_names` replaces the marker throughout the parameters. See [physical names](./physical-names.md).

Credentials use a separate [loading and rotation path](./secrets-engine.md). An ordinary reference never turns a credential into plaintext.
