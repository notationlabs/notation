# notation compile

Build the deployment artifacts without deploying the app. The command runs the declaration program for the selected stage, so the environment it uses still matters.

## Build the shop

Start in `blood/examples/shop`. For this local build use a placeholder account ID.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation compile
```

| Target | What you need | What the build produces |
| --- | --- | --- |
| Infrastructure | Blood and a native C toolchain | A declaration program |
| Blood Lambda | Clang and Zig for a Linux executable, zip for packaging | A `bootstrap` executable for each function |
| Blood Worker | A WebAssembly linker such as `wasm-ld` | WebAssembly and a JavaScript module in a `.modules.json` file |
| TypeScript bundle | Node and the installed TypeScript build tools | Modules for the selected runtime |

Build files live in `.notation/build`. The deployment uses their contents to determine whether function code changed. A Worker and its hosted Durable Object classes share one module bundle.

## Try the Workers locally

With the repository's packages installed, use the shop's runtime check.

```sh [Terminal]
node workers.mjs
```

The check loads both compiled Workers in workerd through Miniflare, binds them to one local KV namespace and sends requests to both. It exercises the generated JavaScript and WebAssembly. [`sim`](./sim.md) runs Blood directly.

## Reuse a build

For an app you have already compiled for its intended environment, run `notation graph --no-compile` or `notation deploy --live --no-compile`. The CLI runs the compiled declaration program again with the selected stage and looks for the required function artifacts. A missing file stops the command.

Rebuild after changing a handler or dependency. Do not start two builds in the same Blood workspace at once. If you add a package to a workspace, include its generated program directories as described under [Module boundaries](../reference/module-boundaries.md).
