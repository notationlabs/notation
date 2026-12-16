import { stateless } from "@notation/resource";
import { Dotenv as DotenvSource } from "../resources/sources/dotenv";
import { Env as Source } from "../resources/sources/env";

export const Env = stateless(Source, {
  config: ["key", "version", "track"],
  deploy: "source",
});

export const Dotenv = stateless(DotenvSource, {
  config: ["path", "key", "track"],
  deploy: "source",
});
