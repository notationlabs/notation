import { isMapped } from "../blueprint.ts";
import { literal, lowerFirst, member } from "../code.ts";
import type { CallContext, Dialect } from "../dialect.ts";

// A call is named by its API operation, such as `CreateLogGroup`.
const CALL = /^[A-Z][A-Za-z0-9]*$/;

// The SDK command of the call, made by the service's client.
function call({ blueprint, call, inputType }: CallContext) {
  if (!CALL.test(call.name)) {
    throw new Error(`${call.name} is not the name of an AWS API operation`);
  }

  const entries: (readonly [string, string])[] = [];
  for (const entry of call.sends.filter(isMapped)) {
    if (entry.in !== undefined) {
      throw new Error(
        `${call.name} sends ${entry.path} in the ${entry.in}, which an SDK command doesn't have`,
      );
    }
    if (entry.path.includes("[")) {
      throw new Error(
        `${call.name} sends ${entry.path} inside a list, which the generator doesn't build`,
      );
    }
    if (entries.some(([, path]) => path === entry.path)) continue;
    entries.push([`input.${member(entry.field)}`, entry.path] as const);
  }

  // The SDK package and the client are named after the service, such as
  // `@aws-sdk/client-cloudwatch-logs` and `cloudWatchLogsClient` for
  // CloudWatch Logs.
  const words = blueprint.service.split(/\s+/);
  const sdkPackage = `@aws-sdk/client-${words.join("-").toLowerCase()}`;
  const client = `${lowerFirst(words.join(""))}Client`;

  return {
    members: [
      `  client: ${client},`,
      `  command: sdk.${call.name}Command,`,
      `  input: (input: ${inputType}) => (${literal(entries)}),`,
    ],
    imports: [
      `import * as sdk from "${sdkPackage}";`,
      `import { ${client} } from "src/resources/utils/aws-clients";`,
    ],
    runtimeImports: [],
  };
}

/**
 * The AWS SDK: a call is an SDK command, and its output is the value. An
 * error is an exception, named by the blueprint's error code.
 */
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

  shared: () => new Map(),
  call,
};
