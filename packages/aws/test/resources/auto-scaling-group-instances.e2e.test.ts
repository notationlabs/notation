/** @module-tag cost */
import { AutoScalingGroup } from "src/resources/auto-scaling";
import { EC2LaunchTemplate } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { defaultVpc } from "../default-vpc";
import { describeE2e, runPrefix } from "../e2e";

const { subnetIds } = await defaultVpc();

describeE2e("AutoScalingGroup with instances", () => {
  testLifecycle(AutoScalingGroup, runPrefix, (prefix) => {
    const template = new EC2LaunchTemplate("template", {
      config: {
        LaunchTemplateName: prefix,
        LaunchTemplateData: {
          ImageId:
            "resolve:ssm:/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64",
          InstanceType: "t3.micro",
        },
        Tags: { Name: prefix },
      },
    });
    const fixed = {
      AutoScalingGroupName: prefix,
      LaunchTemplate: {
        LaunchTemplateId: template.outputRef("LaunchTemplateId"),
        Version: template.outputRef("DefaultVersion"),
      },
      SubnetIds: subnetIds.slice(0, 2),
      PropagatedTags: { Name: prefix },
    };
    return {
      dependencies: { template },
      config: { ...fixed, MinSize: 1, MaxSize: 1 },
      changed: { ...fixed, MinSize: 0, MaxSize: 2, DesiredCapacity: 2 },
      drift: { ...fixed, MinSize: 0, MaxSize: 1, DesiredCapacity: 1 },
      // Scaling changes it, so a read leaves it out.
      writeOnly: ["DesiredCapacity" as const],
      timeout: 900,
    };
  });
});
