import { WorkerScript } from "src/resources/workers/worker-script";
import { example as scriptExample } from "./worker-script.example";

/**
 * Has no `drift`. The only other value of PreviewsEnabled is the previous one,
 * which deploy takes for a stale read for a few seconds after an update.
 */
export const example = (prefix: string) => {
  const { dependencies, config } = scriptExample(prefix);
  const script = new WorkerScript("script", { dependencies, config });
  return {
    dependencies: { script },
    config: { PreviewsEnabled: true },
    changed: { PreviewsEnabled: false },
  };
};
