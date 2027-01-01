import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CognitoIdentity = (
  await optionalPackage(
    "cognito-identity",
    () => import("@notation/blueprints-aws-cognito-identity"),
  )
).CognitoIdentity;

export const cognitoIdentityClient = checked(
  "cognito-identity",
  () => new CognitoIdentity(options()),
);
