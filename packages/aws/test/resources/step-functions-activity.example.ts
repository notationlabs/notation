export const example = (prefix: string) => {
  const Name = `${prefix}-approve-order`;
  return {
    config: { Name, Tags: { run: prefix, stage: "one" } },
    // Leaves out a tag, so that the update removes it.
    changed: { Name, Tags: { run: prefix, team: "shop" } },
    drift: { Name, Tags: { run: prefix, added: "outside" } },
  };
};
