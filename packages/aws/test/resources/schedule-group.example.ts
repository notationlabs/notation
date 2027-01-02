export const example = (prefix: string) => ({
  config: { Name: prefix, Tags: { run: prefix, stage: "one" } },
  // Leaves out a tag, so that the update removes it.
  changed: { Name: prefix, Tags: { run: prefix } },
  drift: { Name: prefix, Tags: { run: prefix, added: "outside" } },
});
