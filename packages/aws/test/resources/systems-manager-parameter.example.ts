export const example = (prefix: string) => {
  const config = {
    Name: `${prefix}-orders-limit`,
    Type: "String" as const,
    Value: "10",
    Description: "The largest order",
    AllowedPattern: "^\\d+$",
    Tags: { run: prefix, stage: "one" },
  };
  return {
    config,
    // Leaves out the pattern and a tag, so that the update removes them.
    changed: {
      Name: config.Name,
      Type: config.Type,
      Value: "twenty",
      Description: "The largest order, in words",
      Tags: { run: prefix },
    },
    drift: {
      ...config,
      Description: "Changed outside",
      Tags: { run: prefix, added: "outside" },
    },
    // AWS needs 30 seconds after a delete before the name can be used again.
    recreate: false,
  };
};
