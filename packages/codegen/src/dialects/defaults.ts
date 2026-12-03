import type { Dialect } from "../dialect.ts";

/**
 * What most providers share: the runtime at `src/api/operation`, no nulls, no
 * runtime params, and a response that `send` returns whole.
 */
export const dialectDefaults: Pick<
  Dialect,
  "runtime" | "nulls" | "runtimeParams" | "responsePath"
> = {
  runtime: "src/api/operation",
  nulls: false,
  runtimeParams: {},
  responsePath: (_call, path) => path,
};
