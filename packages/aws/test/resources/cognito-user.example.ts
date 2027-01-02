import {
  CognitoUserPool,
  type CognitoUser,
} from "src/resources/cognito-identity-provider";
import { randomPassword } from "../password";

type Config = NonNullable<
  ConstructorParameters<typeof CognitoUser>[1]
>["config"];

// The users of the pool sign up with an email address, so Cognito makes up the
// username. `SUPPRESS` keeps Cognito from sending an invitation.
export function example(prefix: string) {
  const pool = new CognitoUserPool("pool", {
    config: {
      PoolName: prefix,
      UsernameAttributes: ["email"],
      Policies: {
        PasswordPolicy: {
          MinimumLength: 12,
          RequireUppercase: false,
          RequireLowercase: false,
          RequireNumbers: false,
          RequireSymbols: false,
        },
      },
    },
  });
  const password = randomPassword("password");
  const config = {
    UserPoolId: pool.outputRef("Id"),
    Username: `${prefix}@shop.example`,
    Attributes: {
      email: `${prefix}@shop.example`,
      email_verified: "true",
      name: "Ada",
      nickname: "ada",
    },
    Enabled: false,
    MessageAction: "SUPPRESS",
    TemporaryPassword: password.credentials.value,
  } satisfies Config;
  const { email, email_verified } = config.Attributes;
  // Leaves out an attribute. The email address stays the same, because Cognito
  // creates a user again only if it is the username.
  const changed = {
    ...config,
    Attributes: { email, email_verified, name: "Ada Lovelace" },
    Enabled: true,
  } satisfies Config;
  return {
    dependencies: { pool, password },
    config,
    changed,
    drift: {
      ...changed,
      Attributes: {
        email: `${prefix}-outside@shop.example`,
        email_verified: "true",
        name: "Changed outside",
      },
    } satisfies Config,
    writeOnly: ["MessageAction" as const],
  };
}
