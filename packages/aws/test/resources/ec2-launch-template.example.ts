// A launch template is free, and nothing launches an instance from this one.
const ImageId =
  "resolve:ssm:/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64";

export function example(prefix: string) {
  const config = (
    InstanceType: "t3.micro" | "t3.small" | "t3.medium",
    stage: string,
  ) => ({
    LaunchTemplateName: prefix,
    VersionDescription: stage,
    LaunchTemplateData: {
      ImageId,
      InstanceType,
      MetadataOptions: {
        HttpTokens: "required" as const,
        HttpPutResponseHopLimit: 1,
      },
      BlockDeviceMappings: [
        {
          DeviceName: "/dev/xvda",
          Ebs: { VolumeSize: 8, VolumeType: "gp3" as const, Encrypted: true },
        },
      ],
      TagSpecifications: [
        {
          ResourceType: "instance" as const,
          Tags: [{ Key: "Name", Value: prefix }],
        },
      ],
    },
    UserData: `#!/bin/sh\necho ${stage}\n`,
    Tags: { Name: prefix, stage },
  });
  return {
    config: config("t3.micro", "one"),
    changed: config("t3.small", "two"),
    drift: config("t3.medium", "outside"),
  };
}
