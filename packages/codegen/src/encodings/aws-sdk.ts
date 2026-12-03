import { isMapped, type Call } from "../blueprint.ts";
import { member } from "../code.ts";
import type { CallCode, EncodingInput, PreparedEncoding } from "../encoding.ts";
import type { DialectFacts } from "../facts.ts";

const CALL = /^[A-Z][A-Za-z0-9]*$/;

type Services = Extract<
  DialectFacts["encoding"],
  { kind: "aws-sdk" }
>["services"];

type Service = Services[string];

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

/** Drafts calls as AWS SDK commands of the given services. */
export function awsSdk(
  services: Services,
  { blueprint }: EncodingInput,
): PreparedEncoding {
  const service = services[blueprint.service];
  if (!service) {
    throw new Error(
      `The package's dialect has no SDK package for ${blueprint.service}. Add it to services in src/api/dialect.ts, and add its client to src/resources/utils/aws-clients.ts.`,
    );
  }
  return { shared: [], call: (call) => sdkCommand(service, call) };
}
