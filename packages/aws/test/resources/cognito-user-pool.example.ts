import type { CognitoUserPool } from "src/resources/cognito-identity-provider";

type Config = NonNullable<
  ConstructorParameters<typeof CognitoUserPool>[1]
>["config"];

// A pool without users is free.
export function example(prefix: string) {
  const team = {
    Name: "team",
    AttributeDataType: "String" as const,
    Mutable: true,
    StringAttributeConstraints: { MinLength: "1", MaxLength: "64" },
  };
  const config = {
    PoolName: prefix,
    Policies: {
      PasswordPolicy: {
        MinimumLength: 12,
        RequireUppercase: true,
        RequireLowercase: true,
        RequireNumbers: true,
        RequireSymbols: false,
      },
    },
    UsernameAttributes: ["email"],
    UsernameConfiguration: { CaseSensitive: false },
    AutoVerifiedAttributes: ["email"],
    AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
    AccountRecoverySetting: {
      RecoveryMechanisms: [{ Priority: 1, Name: "verified_email" }],
    },
    Schema: [team],
    Tags: { run: prefix, stage: "one" },
  } satisfies Config;
  // Leaves out a setting and a tag, and adds an attribute.
  const { AdminCreateUserConfig: _, ...kept } = config;
  const changed = {
    ...kept,
    PoolName: `${prefix}-renamed`,
    Policies: {
      PasswordPolicy: {
        ...config.Policies.PasswordPolicy,
        MinimumLength: 16,
        RequireSymbols: true,
      },
    },
    Schema: [{ Name: "seats", AttributeDataType: "Number" as const }, team],
    Tags: { run: prefix },
  } satisfies Config;
  return {
    config,
    changed,
    drift: {
      ...changed,
      // Not the value before the last update, which would count as a late read.
      Policies: {
        PasswordPolicy: {
          ...changed.Policies.PasswordPolicy,
          MinimumLength: 20,
        },
      },
      Tags: { run: prefix, added: "outside" },
    } satisfies Config,
  };
}
