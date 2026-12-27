# Module analysis

The Blood compiler supplies a schema to each deriver. The Notation package reads that schema to learn what a handler takes and which services it uses. It can find two handlers in the same file because it starts with a function definition.

## Walk a function signature

Start in `blood/packages/notation/function.blood`. `derive_function` creates a metadata builder. `function_items` reads the target's function signature, follows service definitions to their full paths and checks reserved services against the target's supported set.

A parameter can name a plain input, a request body, the entire request or typed claims. Attributes select a wire source explicitly. The adapter keeps enough information to do two things at different times.

1. During declaration, check that a route can supply the handler's required path arguments and that the app provides the services it needs.
2. During invocation, decode the actual argument values and call the typed function.

The generated metadata becomes `notation.Signature` and then a `notation.Function` in the [manifest](./resource-graph.md). The fully qualified path identifies the function to the compiler. Its resource ID identifies the deployed instance to the engine.

## External code

A JavaScript file or TypeScript bundle has no Blood signature. The packager reports entry exports, including star re-exports. The CLI can reject a known missing Lambda export before deployment. An unresolved re-export prevents that inference.

For a handler whose declaration exists in TypeScript, the [TypeScript analyser](../../../docs/internals/module-analysis.md) still handles that module. The graph boundary carries the result. The Blood CLI does not parse the TypeScript syntax.
