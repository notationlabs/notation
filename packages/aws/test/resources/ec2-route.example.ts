import {
  EC2InternetGateway,
  EC2RouteTable,
  EC2Subnet,
  EC2Vpc,
} from "src/resources/ec2";
import { NetworkInterface } from "../ec2";

export function example(prefix: string) {
  const Tags = { Name: prefix };
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags },
  });
  const VpcId = vpc.outputRef("VpcId");
  const subnet = new EC2Subnet("subnet", {
    config: { VpcId, CidrBlock: "10.91.1.0/24", Tags },
  });
  const gateway = new EC2InternetGateway("gateway", {
    config: { VpcId, Tags },
  });
  const networkInterface = new NetworkInterface("interface", {
    config: { SubnetId: subnet.outputRef("SubnetId"), Name: prefix },
  });
  const table = new EC2RouteTable("table", { config: { VpcId, Tags } });
  const route = {
    RouteTableId: table.outputRef("RouteTableId"),
    Destination: "0.0.0.0/0",
  };
  const toInternet = {
    ...route,
    GatewayId: gateway.outputRef("InternetGatewayId"),
  };
  return {
    dependencies: { gateway, networkInterface, table },
    config: toInternet,
    changed: {
      ...route,
      NetworkInterfaceId: networkInterface.outputRef("NetworkInterfaceId"),
    },
    drift: toInternet,
  };
}
