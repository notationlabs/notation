import { stateless } from "@notation/resource";
import { Env as Source } from "../resources/sources/env";

export const Env = stateless(Source, {
  config: ["key", "version", "track"],
  deploy: "source",
});
