export function example(prefix: string) {
  const fixed = {
    GroupName: prefix,
    Strategy: "partition" as const,
    PartitionCount: 2,
  };
  return {
    config: { ...fixed, Tags: { Name: prefix, stage: "one" } },
    changed: { ...fixed, Tags: { Name: prefix, stage: "two" } },
    drift: { ...fixed, Tags: { Name: prefix, added: "outside" } },
  };
}
