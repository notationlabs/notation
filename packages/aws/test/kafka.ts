import { KafkaCluster } from "src/resources/kafka";
import { defaultVpc } from "./default-vpc";
import { closedGroup } from "./network";

const { subnetIds } = await defaultVpc();

/** The settings of the smallest cluster, and the security group it needs. */
export function clusterParts(prefix: string) {
  const group = closedGroup("group", prefix);
  const brokers = (VolumeSize: number) => ({
    InstanceType: "kafka.t3.small",
    ClientSubnets: subnetIds.slice(0, 2),
    SecurityGroups: [group.outputRef("GroupId")],
    StorageInfo: { EbsStorageInfo: { VolumeSize } },
  });
  const off = { Enabled: false };
  return {
    group,
    brokers,
    settings: {
      ClusterName: prefix,
      KafkaVersion: "3.9.x",
      NumberOfBrokerNodes: 2,
      // The policy and the topics of a cluster need the sign-in with IAM.
      ClientAuthentication: {
        Sasl: { Iam: { Enabled: true }, Scram: off },
        Tls: off,
        Unauthenticated: off,
      },
      EncryptionInfo: {
        EncryptionInTransit: { ClientBroker: "TLS" as const, InCluster: true },
      },
    },
  };
}

export function kafkaCluster(prefix: string) {
  const { brokers, settings } = clusterParts(prefix);
  return new KafkaCluster("cluster", {
    config: {
      ...settings,
      BrokerNodeGroupInfo: brokers(1),
      Tags: { Name: prefix },
    },
  });
}
