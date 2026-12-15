import { deployStateless } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";

export async function deploy<T>(evaluate: () => T) {
  let result: T;
  const graph = await collectResourceGraph(
    async () => {
      result = await evaluate();
    },
    { mode: "stateless" },
  );
  await deployStateless(graph.resources, { app: "shop", stage: "prod" });
  return result!;
}
