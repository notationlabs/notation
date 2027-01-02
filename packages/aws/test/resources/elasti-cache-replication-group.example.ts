import {
  ElastiCacheCacheSubnetGroup,
  ElastiCacheUser,
  ElastiCacheUserGroup,
} from "src/resources/elasticache";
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
  const user = new ElastiCacheUser("user", {
    config: {
      UserId: prefix,
      UserName: prefix,
      Engine: "valkey",
      AccessString: "on ~* +@read",
      AuthenticationMode: { Type: "iam" },
    },
  });
  const users = new ElastiCacheUserGroup("users", {
    config: {
      UserGroupId: prefix,
      Engine: "valkey",
      UserIds: [user.outputRef("UserId")],
    },
  });
  const one = closedGroup("one", prefix);
  const two = closedGroup("two", prefix);
  const fixed = {
    ReplicationGroupId: prefix,
    Engine: "valkey" as const,
    CacheNodeType: "cache.t4g.micro",
    ClusterMode: "disabled" as const,
    CacheSubnetGroupName: subnets.outputRef("CacheSubnetGroupName"),
    AtRestEncryptionEnabled: true,
    TransitEncryptionEnabled: true,
    UserGroupIds: [users.outputRef("UserGroupId")],
  };
  return {
    dependencies: { subnets, users, one, two },
    config: {
      ...fixed,
      ReplicationGroupDescription: "one",
      ReplicasPerNodeGroup: 0,
      SecurityGroupIds: [one.outputRef("GroupId")],
      PreferredMaintenanceWindow: "sun:03:00-sun:04:00",
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      ReplicationGroupDescription: "two",
      ReplicasPerNodeGroup: 1,
      AutomaticFailoverEnabled: true,
      MultiAZEnabled: true,
      SecurityGroupIds: [two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "mon:03:00-mon:04:00",
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      ReplicationGroupDescription: "outside",
      ReplicasPerNodeGroup: 1,
      AutomaticFailoverEnabled: false,
      MultiAZEnabled: false,
      SecurityGroupIds: [one.outputRef("GroupId"), two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "tue:03:00-tue:04:00",
      Tags: { Name: prefix, added: "outside" },
    },
    // Another create takes about a quarter of an hour.
    recreate: false,
    timeout: 1800,
  };
}
