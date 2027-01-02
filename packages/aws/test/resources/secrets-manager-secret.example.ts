export function example(prefix: string) {
  return {
    config: {
      Name: prefix,
      Description: "one",
      Tags: { Name: prefix, stage: "one" },
    },
    // Leaves out the description, so that the update clears it.
    changed: { Name: prefix, Tags: { Name: prefix, stage: "two" } },
    drift: {
      Name: prefix,
      Description: "set outside",
      Tags: { Name: prefix, added: "outside" },
    },
    // AWS keeps the name of a deleted secret for 30 days.
    recreate: false,
  };
}
