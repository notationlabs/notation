import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const APIGateway = (
  await optionalPackage(
    "api-gateway",
    () => import("@notation/blueprints-aws-api-gateway"),
    "api-gateway-rest",
  )
).APIGateway;

export const apiGatewayClient = checked(
  "api-gateway",
  () => new APIGateway(options()),
);
