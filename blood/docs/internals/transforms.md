# Generated entry points

A derive adds declaration and invocation functions to the app. The deployment compiler then writes a small target program that provides the services the handler needs. Keeping the two steps separate lets a test use the same handler with local layers.

## Lambda

`blood/packages/cli/build.blood` collects Lambda functions into a generated package. Each source imports the app and Notation. Its `main` supplies the runtime and service layers and hands invocations to the generated adapter. The set of allowed environment variable names comes from the declaration. Secret values are supplied at deployment.

The compiler builds an `aarch64-unknown-linux-gnu` executable at `.notation/build/<id>/bootstrap`. The linker wrapper sends Linux links through Zig. Each executable has its own archive. A [code hash](./bundle-cache.md) connects it to its function.

## Workers and objects

`worker.blood` groups handlers by the resource that hosts them. It gives the Worker and each hosted Durable Object a WebAssembly entry point, then adds entry points for methods owned by each one. The generated JavaScript module exposes the matching fetch, RPC and tail handlers.

Each call has its own memory and input. When a binding needs an asynchronous host operation, the JavaScript adapter suspends the WebAssembly call and resumes it with the result. Replaying the handler from the beginning could repeat a write.

The final `.modules.json` contains the loader and WebAssembly. Either can change the resource's code hash. A hosted object's code is part of that Worker version.

## Simulation

The simulator provides a local call and collects the resulting effects. It can check whether a request decodes, which message the handler emits and which subscriber receives it. Test the generated target separately when the question involves the Lambda runtime loop or a Worker host binding.
