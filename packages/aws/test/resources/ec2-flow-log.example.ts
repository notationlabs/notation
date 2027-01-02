import { text } from "@notation/resource";
import { EC2Vpc } from "src/resources/ec2";
import { IAMRole, IAMRolePolicy } from "src/resources/iam";
import { LambdaLogGroup } from "src/resources/lambda";

// The VPC has no network interface, so there is no traffic to record.
export function example(prefix: string) {
  const Tags = { Name: prefix };
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags },
  });
  const logGroup = new LambdaLogGroup("logs", { config: {} });
  const role = new IAMRole("role", {
    config: {
      RoleName: `${prefix}-flow-logs`,
      AssumeRolePolicyDocument: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "vpc-flow-logs.amazonaws.com" },
            Action: "sts:AssumeRole",
          },
        ],
      }),
    },
  });
  const logGroupName = logGroup.outputRef("logGroupName");
  // Without the right to create a log group, EC2 can't make the group of the
  // test again after the test deleted it.
  const policy = new IAMRolePolicy("policy", {
    config: {
      RoleName: role.outputRef("RoleName"),
      PolicyName: "write-logs",
      PolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: ["logs:CreateLogStream", "logs:PutLogEvents"],
            Resource: text`arn:aws:logs:*:*:log-group:${logGroupName}:*`,
          },
        ],
      },
    },
  });
  const fixed = {
    ResourceId: vpc.outputRef("VpcId"),
    ResourceType: "VPC" as const,
    TrafficType: "REJECT" as const,
    LogDestinationType: "cloud-watch-logs" as const,
    LogGroupName: logGroupName,
    LogFormat: "${srcaddr} ${dstaddr} ${action}",
    DeliverLogsPermissionArn: role.outputRef("Arn"),
    MaxAggregationInterval: 600 as const,
  };
  return {
    dependencies: { vpc, logGroup, policy },
    config: { ...fixed, Tags: { ...Tags, stage: "one" } },
    changed: { ...fixed, Tags: { ...Tags, stage: "two" } },
    drift: { ...fixed, Tags: { ...Tags, added: "outside" } },
  };
}
