import { clusterParts } from "../kafka";

export function example(prefix: string) {
  const { group, brokers, settings } = clusterParts(prefix);
  return {
    dependencies: { group },
    config: {
      ...settings,
      BrokerNodeGroupInfo: brokers(1),
      EnhancedMonitoring: "DEFAULT" as const,
      Tags: { Name: prefix, stage: "one" },
    },
    // MSK grows the storage by at least 10 GiB.
    changed: {
      ...settings,
      BrokerNodeGroupInfo: brokers(11),
      EnhancedMonitoring: "PER_BROKER" as const,
      Tags: { Name: prefix, stage: "two" },
    },
    // MSK changes the storage at most once in six hours.
    drift: {
      ...settings,
      BrokerNodeGroupInfo: brokers(11),
      EnhancedMonitoring: "PER_TOPIC_PER_BROKER" as const,
      Tags: { Name: prefix, added: "outside" },
    },
    // Another create takes about half an hour.
    recreate: false,
    timeout: 5400,
  };
}
