import type { EC2VpcEndpointPolicyDocument } from "src/resources/ec2";
import { region } from "../e2e";
import { defaultVpc } from "../default-vpc";

const { VpcId } = await defaultVpc();

const policy = (Action: string[]): EC2VpcEndpointPolicyDocument => ({
  Version: "2012-10-17",
  Statement: [{ Effect: "Allow", Principal: "*", Action, Resource: "*" }],
});

/** Without a route table, the endpoint gets no traffic. */
export function example(prefix: string) {
  const fixed = { VpcId, ServiceName: `com.amazonaws.${region}.s3` };
  return {
    config: {
      ...fixed,
      // EC2 returns a list with one action as a string.
      PolicyDocument: policy(["s3:GetObject"]),
      Tags: { Name: prefix, stage: "one" },
    },
    // Leaves out the policy, so that the update sets AWS's own one.
    changed: { ...fixed, Tags: { Name: prefix, stage: "two" } },
    drift: {
      ...fixed,
      PolicyDocument: policy(["s3:ListBucket", "s3:GetObject"]),
      Tags: { Name: prefix, added: "outside" },
    },
  };
}
