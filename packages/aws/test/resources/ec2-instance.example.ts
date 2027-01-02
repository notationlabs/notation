import { EC2LaunchTemplate, EC2SecurityGroup } from "src/resources/ec2";
import { defaultVpc } from "../default-vpc";

const { VpcId, subnetIds } = await defaultVpc();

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
  const group = (id: string) =>
    new EC2SecurityGroup(id, {
      config: {
        VpcId,
        Description: "A Notation test",
        Tags: { Name: prefix },
      },
    });
  const one = group("one");
  const two = group("two");
  const fixed = {
    LaunchTemplate: {
      LaunchTemplateId: template.outputRef("LaunchTemplateId"),
      Version: template.outputRef("DefaultVersion"),
    },
    SubnetId: subnetIds[0]!,
  };
  const settings = (HttpPutResponseHopLimit: number, CpuCredits: string) => ({
    MetadataOptions: {
      HttpTokens: "required" as const,
      HttpPutResponseHopLimit,
    },
    CreditSpecification: { CpuCredits },
  });
  return {
    dependencies: { template, one, two },
    config: {
      ...fixed,
      ...settings(1, "standard"),
      SecurityGroupIds: [one.outputRef("GroupId")],
      SourceDestCheck: false,
      InstanceInitiatedShutdownBehavior: "stop" as const,
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      ...settings(2, "unlimited"),
      SecurityGroupIds: [two.outputRef("GroupId"), one.outputRef("GroupId")],
      InstanceInitiatedShutdownBehavior: "terminate" as const,
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      ...settings(3, "standard"),
      SecurityGroupIds: [one.outputRef("GroupId")],
      SourceDestCheck: false,
      InstanceInitiatedShutdownBehavior: "stop" as const,
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 600,
  };
}
