import { setTimeout as sleep } from "node:timers/promises";
import {
  AttachRolePolicyCommand,
  CreateRoleCommand,
  DeleteRoleCommand,
  DetachRolePolicyCommand,
} from "@aws-sdk/client-iam";
import { afterAll, beforeAll } from "vitest";
import { ec2Client } from "src/resources/ec2/client";
import { ecsClient } from "src/resources/ecs/client";
import { cloudMapClient } from "src/resources/servicediscovery/client";
import { vpcLatticeClient } from "src/resources/vpc-lattice/client";
import { defaultVpc } from "./default-vpc";
import { clients, runPrefix } from "./e2e";

export type EcsNetwork = { ClusterArn: string; Subnets: string[] };

/**
 * Creates an empty cluster, which is free, before the tests of a file, and
 * deletes it after them. Call the result in a test to get the cluster and the
 * subnets of the default VPC, which the tests only read.
 */
export function useCluster(): () => EcsNetwork {
  let network: EcsNetwork | undefined;
  let ClusterArn: string | undefined;
  beforeAll(async () => {
    const { Subnets } = await ec2Client().describeSubnets({
      Filters: [{ Name: "default-for-az", Values: ["true"] }],
    });
    const subnets = Subnets?.map((subnet) => subnet.SubnetId!) ?? [];
    if (!subnets.length) throw new Error("The region has no default VPC.");
    const { cluster } = await ecsClient().createCluster({
      clusterName: runPrefix,
    });
    ClusterArn = cluster!.clusterArn!;
    network = { ClusterArn, Subnets: subnets.slice(0, 2) };
  });
  afterAll(async () => {
    if (ClusterArn) await ecsClient().deleteCluster({ cluster: ClusterArn });
  });
  return () => {
    if (!network) throw new Error("The cluster does not exist yet.");
    return network;
  };
}

export type EcsConnections = {
  NamespaceArn: string;
  TargetGroupArn: string;
  RoleArn: string;
};

const rolePolicies = [
  "arn:aws:iam::aws:policy/service-role/AmazonECSInfrastructureRolePolicyForVolumes",
  "arn:aws:iam::aws:policy/AmazonECSInfrastructureRolePolicyForVpcLattice",
];

/**
 * Creates what a service needs for Service Connect, VPC Lattice and volumes: a
 * Cloud Map namespace, a target group, and a role for ECS. All of them are
 * free. Deletes them after the tests, with the Cloud Map services that ECS left
 * in the namespace.
 */
export function useConnections(): () => EcsConnections {
  const cleanups: (() => Promise<unknown>)[] = [];
  let connections: EcsConnections | undefined;
  beforeAll(async () => {
    const { VpcId } = await defaultVpc();
    const RoleName = runPrefix;
    const { Role } = await clients.iam.send(
      new CreateRoleCommand({
        RoleName,
        AssumeRolePolicyDocument: JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: { Service: "ecs.amazonaws.com" },
              Action: "sts:AssumeRole",
            },
          ],
        }),
      }),
    );
    cleanups.push(() => clients.iam.send(new DeleteRoleCommand({ RoleName })));
    for (const PolicyArn of rolePolicies) {
      await clients.iam.send(
        new AttachRolePolicyCommand({ RoleName, PolicyArn }),
      );
      cleanups.push(() =>
        clients.iam.send(new DetachRolePolicyCommand({ RoleName, PolicyArn })),
      );
    }
    const group = await vpcLatticeClient().createTargetGroup({
      name: runPrefix,
      type: "IP",
      config: { port: 80, protocol: "HTTP", vpcIdentifier: VpcId },
    });
    cleanups.push(() =>
      vpcLatticeClient().deleteTargetGroup({ targetGroupIdentifier: group.id }),
    );
    const { OperationId } = await cloudMapClient().createHttpNamespace({
      Name: runPrefix,
    });
    const Id = (await finished(OperationId)).NAMESPACE!;
    cleanups.push(() => deleteNamespace(Id));
    const { Namespace } = await cloudMapClient().getNamespace({ Id });
    // ECS assumes the role when it creates a service. IAM takes a few seconds
    // to apply a new role everywhere.
    await sleep(15_000);
    connections = {
      NamespaceArn: Namespace.Arn,
      TargetGroupArn: group.arn,
      RoleArn: Role!.Arn!,
    };
  });
  afterAll(async () => {
    const errors: unknown[] = [];
    for (const cleanup of cleanups.reverse()) {
      await cleanup().catch((error) => errors.push(error));
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, `Cleanup failed for ${runPrefix}.`);
    }
  });
  return () => {
    if (!connections) throw new Error("The connections do not exist yet.");
    return connections;
  };
}

async function deleteNamespace(Id: string): Promise<void> {
  const { Services } = await cloudMapClient().listServices({
    Filters: [{ Name: "NAMESPACE_ID", Values: [Id] }],
  });
  for (const service of Services) {
    await cloudMapClient().deleteService({ Id: service.Id });
  }
  const { OperationId } = await cloudMapClient().deleteNamespace({ Id });
  await finished(OperationId);
}

/** Waits for an operation of Cloud Map and returns the IDs that it affected. */
async function finished(OperationId: string): Promise<Record<string, string>> {
  for (;;) {
    const { Operation } = await cloudMapClient().getOperation({ OperationId });
    if (Operation.Status === "SUCCESS") return Operation.Targets;
    if (Operation.Status === "FAIL") throw new Error(Operation.ErrorMessage);
    await sleep(2_000);
  }
}
