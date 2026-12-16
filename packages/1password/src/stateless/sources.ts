import { stateless } from "@notation/resource";
import { OnePasswordSecret } from "../resources";

export const Field = stateless(OnePasswordSecret, {
  config: ["reference", "track"],
  deploy: "source",
});
