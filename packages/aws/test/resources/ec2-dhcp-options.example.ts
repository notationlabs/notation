export function example(prefix: string) {
  const fixed = {
    DhcpConfigurations: [
      { Key: "domain-name", Values: [`${prefix}.internal`] },
      { Key: "domain-name-servers", Values: ["AmazonProvidedDNS"] },
    ],
  };
  return {
    config: { ...fixed, Tags: { Name: prefix, stage: "one" } },
    changed: { ...fixed, Tags: { Name: prefix, stage: "two" } },
    drift: { ...fixed, Tags: { Name: prefix, added: "outside" } },
  };
}
