import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CognitoIdentityProvider = (
  await optionalPackage(
    "cognito-identity-provider",
    () => import("@notation/blueprints-aws-cognito-identity-provider"),
  )
).CognitoIdentityProvider;

export const cognitoIdentityProviderClient = checked(
  "cognito-identity-provider",
  () => new CognitoIdentityProvider(options()),
);
