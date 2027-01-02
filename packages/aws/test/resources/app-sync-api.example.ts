import type { AppSyncApi } from "src/resources/appsync";
import { serviceRole } from "../service-role";

type Config = NonNullable<
  ConstructorParameters<typeof AppSyncApi>[1]
>["config"];

const iam = { authType: "AWS_IAM" } as const;
const apiKey = { authType: "API_KEY" } as const;

/** Nobody publishes an event, so the API is free. */
export function example(prefix: string) {
  const role = serviceRole(`${prefix}-logs`, "appsync.amazonaws.com");
  const modes = {
    connectionAuthModes: [iam],
    defaultPublishAuthModes: [iam],
    defaultSubscribeAuthModes: [iam],
  };
  return {
    dependencies: { role },
    config: {
      ApiName: prefix,
      OwnerContact: "The shop",
      EventConfig: {
        ...modes,
        // AppSync fills in the lifetimes of the tokens.
        authProviders: [
          iam,
          {
            authType: "OPENID_CONNECT",
            openIDConnectConfig: { issuer: "https://accounts.google.com" },
          },
        ],
        logConfig: {
          logLevel: "ERROR",
          cloudWatchLogsRoleArn: role.outputRef("Arn"),
        },
      },
      Tags: { run: prefix, stage: "one" },
    } satisfies Config,
    // Leaves out the contact and the log, so that the update removes them.
    changed: {
      ApiName: `${prefix}-renamed`,
      EventConfig: {
        ...modes,
        authProviders: [iam, apiKey],
        defaultSubscribeAuthModes: [iam, apiKey],
      },
      Tags: { run: prefix },
    } satisfies Config,
    drift: {
      ApiName: `${prefix}-outside`,
      EventConfig: { ...modes, authProviders: [iam] },
      Tags: { run: prefix, added: "outside" },
    } satisfies Config,
  };
}
