import { EC2SecurityGroup } from "src/resources/ec2";
import { defaultVpc } from "./default-vpc";

const { VpcId } = await defaultVpc();

/** Declares a security group in the default VPC that lets no traffic in. */
export const closedGroup = (id: string, prefix: string) =>
  new EC2SecurityGroup(id, {
    config: {
      VpcId,
      Description: "A Notation test",
      Tags: { Name: prefix },
    },
  });
