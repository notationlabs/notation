import { BatchComputeEnvironment } from "src/resources/batch";
import { defaultSecurityGroup, defaultVpc } from "../default-vpc";

const { VpcId, subnetIds } = await defaultVpc();
const securityGroupIds = [await defaultSecurityGroup(VpcId)];

const limit = (maxTimeSeconds: number) => ({
  reason: "CAPACITY:INSUFFICIENT_INSTANCE_CAPACITY",
  state: "RUNNABLE" as const,
  maxTimeSeconds,
  action: "CANCEL" as const,
});

/** No job is submitted, so the queue and its environment are free. */
export function example(prefix: string) {
  const environment = new BatchComputeEnvironment("environment", {
    config: {
      ComputeEnvironmentName: `${prefix}-queue`,
      Type: "MANAGED",
      ComputeResources: {
        type: "FARGATE",
        maxvCpus: 1,
        subnets: [subnetIds[0]!],
        securityGroupIds,
      },
    },
  });
  const fixed = {
    JobQueueName: `${prefix}-queue`,
    ComputeEnvironmentOrder: [
      {
        order: 1,
        computeEnvironment: environment.outputRef("ComputeEnvironmentArn"),
      },
    ],
  };
  return {
    dependencies: { environment },
    config: {
      ...fixed,
      Priority: 1,
      JobStateTimeLimitActions: [limit(600)],
      Tags: { run: prefix, stage: "one" },
    },
    // Leaves out the time limit, so that the update removes it.
    changed: {
      ...fixed,
      Priority: 2,
      State: "DISABLED" as const,
      Tags: { run: prefix },
    },
    drift: {
      ...fixed,
      Priority: 3,
      JobStateTimeLimitActions: [limit(900)],
      Tags: { run: prefix, added: "outside" },
    },
  };
}
