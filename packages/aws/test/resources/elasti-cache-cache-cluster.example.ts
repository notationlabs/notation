import { ElastiCacheCacheSubnetGroup } from "src/resources/elasticache";
import { defaultVpc } from "../default-vpc";
import { closedGroup } from "../network";

const { subnetIds } = await defaultVpc();

export function example(prefix: string) {
  const subnets = new ElastiCacheCacheSubnetGroup("subnets", {
    config: {
      CacheSubnetGroupName: prefix,
      CacheSubnetGroupDescription: "A Notation test",
      SubnetIds: subnetIds.slice(0, 2),
      Tags: { Name: prefix },
    },
  });
  const one = closedGroup("one", prefix);
  const two = closedGroup("two", prefix);
  const fixed = {
    CacheClusterId: prefix,
    Engine: "memcached" as const,
    CacheNodeType: "cache.t4g.micro",
    CacheSubnetGroupName: subnets.outputRef("CacheSubnetGroupName"),
  };
  return {
    dependencies: { subnets, one, two },
    config: {
      ...fixed,
      NumCacheNodes: 1,
      SecurityGroupIds: [one.outputRef("GroupId")],
      PreferredMaintenanceWindow: "sun:03:00-sun:04:00",
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      NumCacheNodes: 2,
      SecurityGroupIds: [two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "mon:03:00-mon:04:00",
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      NumCacheNodes: 2,
      SecurityGroupIds: [one.outputRef("GroupId"), two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "tue:03:00-tue:04:00",
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 1800,
  };
}
