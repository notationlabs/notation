import { EC2LaunchTemplate } from "src/resources/ec2";
import { ElasticLoadBalancingV2TargetGroup } from "src/resources/elastic-load-balancing-v2";
import { defaultVpc } from "../default-vpc";

const { VpcId, subnetIds } = await defaultVpc();

// The size stays 0, so the group never starts an instance. The target group has
// no load balancer. All of it is free.
export function example(prefix: string) {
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
  const target = new ElasticLoadBalancingV2TargetGroup("target", {
    config: {
      TargetGroupName: prefix,
      TargetType: "instance",
      Protocol: "HTTP",
      Port: 8080,
      VpcId,
      Tags: { Name: prefix },
    },
  });
  const size = { MinSize: 0, MaxSize: 0, DesiredCapacity: 0 };
  const LaunchTemplate = {
    LaunchTemplateId: template.outputRef("LaunchTemplateId"),
    Version: template.outputRef("DefaultVersion"),
  };
  const TrafficSources = [
    { Identifier: target.outputRef("TargetGroupArn"), Type: "elbv2" as const },
  ];
  return {
    dependencies: { template, target },
    config: {
      AutoScalingGroupName: prefix,
      LaunchTemplate,
      ...size,
      SubnetIds: subnetIds.slice(0, 3),
      HealthCheckType: "ELB,EBS",
      HealthCheckGracePeriod: 60,
      MaxInstanceLifetime: 86_400,
      DefaultInstanceWarmup: 30,
      InstanceMaintenancePolicy: {
        MinHealthyPercentage: 90,
        MaxHealthyPercentage: 120,
      },
      TrafficSources: [],
      Tags: { stage: "one", kind: "group" },
      PropagatedTags: { Name: prefix },
    },
    // It leaves out the settings that deploy has to clear.
    changed: {
      AutoScalingGroupName: prefix,
      LaunchTemplate,
      ...size,
      SubnetIds: subnetIds.slice(0, 2).reverse(),
      HealthCheckGracePeriod: 30,
      DefaultCooldown: 120,
      TerminationPolicies: ["OldestInstance", "Default"],
      CapacityRebalance: true,
      TrafficSources,
      Tags: { stage: "two" },
      PropagatedTags: { Name: prefix, kind: "instance" },
    },
    drift: {
      AutoScalingGroupName: prefix,
      LaunchTemplate,
      ...size,
      SubnetIds: subnetIds.slice(0, 1),
      HealthCheckGracePeriod: 90,
      DefaultCooldown: 200,
      TerminationPolicies: ["NewestInstance"],
      CapacityRebalance: false,
      TrafficSources: [],
      Tags: { stage: "outside" },
      PropagatedTags: { Name: prefix },
    },
    writeOnly: ["DesiredCapacity" as const],
  };
}
