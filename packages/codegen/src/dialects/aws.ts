import { isMapped, type Call } from "../blueprint.ts";
import { member } from "../code.ts";
import type { CallCode, Dialect } from "../dialect.ts";

const CALL = /^[A-Z][A-Za-z0-9]*$/;

type Service = { sdkPackage: string; client: string };

// The names don't follow from the service's name, so each service is listed.
const SERVICES: Record<string, Service> = {
  "CloudWatch Logs": {
    sdkPackage: "@aws-sdk/client-cloudwatch-logs",
    client: "cloudWatchLogsClient",
  },
};

function sdkCommand(service: Service, call: Call): CallCode {
  if (!CALL.test(call.name)) {
    throw new Error(`${call.name} is not the name of an AWS API operation`);
  }

  const entries: [string, string][] = [];
  for (const entry of call.sends.filter(isMapped)) {
    if (entry.in !== undefined) {
      throw new Error(
        `${call.name} sends ${entry.path} in the ${entry.in}, which an SDK command doesn't have`,
      );
    }
    entries.push([`input.${member(entry.field)}`, entry.path]);
  }

  const { sdkPackage, client } = service;
  return {
    members: [
      { name: "client", value: client },
      { name: "command", value: `sdk.${call.name}Command` },
      { name: "input", value: { request: entries }, ofInput: true },
    ],
    imports: [
      { from: sdkPackage, namespace: "sdk" },
      { from: "src/resources/utils/aws-clients", names: [client] },
    ],
  };
}

/** Drafts calls as AWS SDK commands, for packages/aws. */
export const aws: Dialect = {
  runtime: "src/api/operation",
  nulls: false,
  runtimeParams: {},
  responsePath: (_call, path) => path,

  matcher(error, message) {
    return {
      ...(error.code !== undefined && { name: error.code }),
      ...(error.status !== undefined && { status: error.status }),
      ...(message !== undefined && { message }),
    };
  },

  prepare({ blueprint }) {
    const service = SERVICES[blueprint.service];
    if (!service) {
      throw new Error(
        `The AWS dialect doesn't know the SDK package of ${blueprint.service}. Add it to SERVICES in packages/codegen/src/dialects/aws.ts, and add its client to packages/aws/src/resources/utils/aws-clients.ts.`,
      );
    }
    return { shared: [], call: (call) => sdkCommand(service, call) };
  },
};
