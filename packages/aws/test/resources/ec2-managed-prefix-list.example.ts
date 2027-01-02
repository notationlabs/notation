export function example(prefix: string) {
  const fixed = { AddressFamily: "IPv4" as const };
  return {
    config: {
      ...fixed,
      PrefixListName: prefix,
      MaxEntries: 2,
      Entries: [
        { Cidr: "198.51.100.0/24", Description: "Berlin" },
        { Cidr: "192.0.2.0/24", Description: "London" },
      ],
      Tags: { Name: prefix, stage: "one" },
    },
    // A longer list, in which one range has another description.
    changed: {
      ...fixed,
      PrefixListName: `${prefix}-renamed`,
      MaxEntries: 4,
      Entries: [
        { Cidr: "203.0.113.0/24" },
        { Cidr: "192.0.2.0/24", Description: "Paris" },
        { Cidr: "10.0.0.0/8", Description: "Office" },
      ],
      Tags: { Name: prefix, stage: "two" },
    },
    // A shorter list.
    drift: {
      ...fixed,
      PrefixListName: `${prefix}-outside`,
      MaxEntries: 1,
      Entries: [{ Cidr: "172.16.0.0/12" }],
      Tags: { Name: prefix, added: "outside" },
    },
  };
}
