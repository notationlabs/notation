import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const VPCLattice = (
  await optionalPackage(
    "vpc-lattice",
    () => import("@notation/blueprints-aws-vpc-lattice"),
  )
).VPCLattice;

export const vpcLatticeClient = checked(
  "vpc-lattice",
  () => new VPCLattice(options()),
);
