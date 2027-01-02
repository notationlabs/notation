import { AmazonRoute53HostedZone } from "src/resources/route53";

export function example(prefix: string) {
  const Name = `${prefix}.test`;
  const zone = new AmazonRoute53HostedZone("zone", { config: { Name } });
  const key = {
    HostedZoneId: zone.outputRef("Id"),
    Name: `www.${Name}`,
    Type: "A" as const,
  };
  return {
    dependencies: { zone },
    config: {
      ...key,
      TTL: 60,
      ResourceRecords: [{ Value: "192.0.2.11" }, { Value: "192.0.2.10" }],
    },
    drift: { ...key, TTL: 30, ResourceRecords: [{ Value: "192.0.2.99" }] },
    changed: {
      ...key,
      TTL: 120,
      ResourceRecords: [{ Value: "192.0.2.12" }, { Value: "192.0.2.10" }],
    },
  };
}
