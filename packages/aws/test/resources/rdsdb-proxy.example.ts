import { SecretsManagerSecret } from "src/resources/secrets-manager";
import { databaseSubnets } from "../databases";
import { closedGroup } from "../network";
import { serviceRole } from "../service-role";

/** The proxy has no database behind it. */
export function example(prefix: string) {
  const role = serviceRole(prefix, "rds.amazonaws.com");
  const secret = new SecretsManagerSecret("secret", {
    config: { Name: prefix, Tags: { Name: prefix } },
  });
  const one = closedGroup("one", prefix);
  const two = closedGroup("two", prefix);
  const fixed = {
    DBProxyName: prefix,
    EngineFamily: "POSTGRESQL" as const,
    RoleArn: role.outputRef("Arn"),
    VpcSubnetIds: databaseSubnets,
    Auth: [
      {
        AuthScheme: "SECRETS" as const,
        IAMAuth: "DISABLED" as const,
        SecretArn: secret.outputRef("ARN"),
      },
    ],
    DefaultAuthScheme: "NONE" as const,
  };
  return {
    dependencies: { role, secret, one, two },
    config: {
      ...fixed,
      VpcSecurityGroupIds: [one.outputRef("GroupId")],
      RequireTLS: true,
      DebugLogging: false,
      IdleClientTimeout: 600,
      Tags: { Name: prefix, stage: "one" },
    },
    // Leaves out the timeout, so that the update sets the default.
    changed: {
      ...fixed,
      VpcSecurityGroupIds: [two.outputRef("GroupId")],
      RequireTLS: false,
      DebugLogging: false,
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      VpcSecurityGroupIds: [one.outputRef("GroupId"), two.outputRef("GroupId")],
      RequireTLS: false,
      DebugLogging: false,
      IdleClientTimeout: 300,
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 1200,
  };
}
