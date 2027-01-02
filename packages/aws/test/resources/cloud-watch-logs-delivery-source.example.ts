import { EventBus } from "src/resources/event-bridge";

/** The bus gets no events, so it sends no logs. */
export function example(prefix: string) {
  const bus = new EventBus("bus");
  const config = {
    DeliverySourceName: prefix,
    ResourceArn: bus.outputRef("Arn"),
    LogType: "ERROR_LOGS",
  };
  return {
    dependencies: { bus },
    // AWS can change only the tags.
    config: { ...config, Tags: { run: prefix, stage: "one" } },
    changed: { ...config, Tags: { run: prefix } },
    drift: { ...config, Tags: { run: prefix, added: "outside" } },
  };
}
