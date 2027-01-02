import { getAwsAccountId } from "src/resources/context";
import { region } from "../e2e";

const account = await getAwsAccountId();

// Lambda doesn't check that the signing profiles exist. AWS Signer keeps a
// canceled profile for years, so the test doesn't make one.
export const example = (prefix: string) => {
  const publishers = (...names: string[]) => ({
    SigningProfileVersionArns: names.map(
      (name) =>
        `arn:aws:signer:${region}:${account}:/signing-profiles/${name}/abcdefghij`,
    ),
  });
  return {
    config: {
      Description: prefix,
      AllowedPublishers: publishers("ne2e_b", "ne2e_a"),
      CodeSigningPolicies: { UntrustedArtifactOnDeployment: "Warn" as const },
    },
    changed: {
      Description: `${prefix} changed`,
      AllowedPublishers: publishers("ne2e_a"),
      CodeSigningPolicies: {
        UntrustedArtifactOnDeployment: "Enforce" as const,
      },
    },
    drift: {
      Description: `${prefix} outside`,
      AllowedPublishers: publishers("ne2e_c"),
      CodeSigningPolicies: { UntrustedArtifactOnDeployment: "Warn" as const },
    },
  };
};
