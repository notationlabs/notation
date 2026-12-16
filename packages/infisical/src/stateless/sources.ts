import { stateless } from "@notation/resource";
import { InfisicalSecret } from "../resources";

export const Secret = stateless(InfisicalSecret, {
  config: ["projectId", "environment", "path", "key", "track"],
  deploy: "source",
});
