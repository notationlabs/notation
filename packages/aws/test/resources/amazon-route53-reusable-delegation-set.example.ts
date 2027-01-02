import { AmazonRoute53HostedZone } from "src/resources/route53";

export function example(prefix: string) {
  const zone = new AmazonRoute53HostedZone("zone", {
    config: { Name: `${prefix}.test` },
  });
  return {
    dependencies: { zone },
    config: {},
    // Asks for the name servers of the zone.
    changed: { HostedZoneId: zone.outputRef("Id") },
    refusesReplace: "would give it other name servers",
  };
}
