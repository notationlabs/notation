import { WorkerScript } from "src/resources/workers/worker-script";
import { example as scriptExample } from "./worker-script.example";

export const example = (prefix: string) => {
  const script = scriptExample(prefix);
  const options = { dependencies: script.dependencies, config: script.config };
  const one = new WorkerScript("one", options);
  const two = new WorkerScript("two", options);
  const config = {
    Hostname: `${prefix}-worker.${process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME}`,
    Script: one.outputRef("ScriptName"),
  };
  return {
    dependencies: { one, two },
    config,
    changed: {
      ...config,
      Script: two.outputRef("ScriptName"),
      PreviewsEnabled: true,
    },
    drift: config,
  };
};
