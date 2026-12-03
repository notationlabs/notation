import { isMapped, type Call } from "../blueprint.ts";
import type { EncodingInput, Member, PreparedEncoding } from "../encoding.ts";
import type { Expression } from "../expr.ts";
import type { DialectFacts } from "../facts.ts";

const CALL = /^[A-Z][A-Za-z0-9]*$/;

type AwsSdk = Extract<DialectFacts["encoding"], { kind: "aws-sdk" }>;

type Service = AwsSdk["services"][string];

function sdkCommand(
  clientModule: string,
  service: Service,
  call: Call,
): Member[] {
  if (!CALL.test(call.name)) {
    throw new Error(`${call.name} is not the name of an AWS API operation`);
  }

  const entries: [Expression, string][] = [];
  for (const entry of call.sends.filter(isMapped)) {
    if (entry.in !== undefined) {
      throw new Error(
        `${call.name} sends ${entry.path} in the ${entry.in}, which an SDK command doesn't have`,
      );
    }
    entries.push([{ input: entry.field }, entry.path]);
  }

  return [
    {
      name: "client",
      value: {
        imported: service.client,
        from: clientModule,
      },
    },
    {
      name: "command",
      value: {
        imported: `${call.name}Command`,
        from: service.sdkPackage,
        namespace: "sdk",
      },
    },
    { name: "input", value: { request: entries }, ofInput: true },
  ];
}

/** Drafts calls as AWS SDK commands of the given services. */
export function awsSdk(
  { clientModule, services }: AwsSdk,
  { blueprint }: EncodingInput,
): PreparedEncoding {
  const service = services[blueprint.service];
  if (!service) {
    throw new Error(
      `The package's dialect has no SDK package for ${blueprint.service}. Add it to services in src/api/dialect.ts, and add its client to ${clientModule}.ts.`,
    );
  }
  return {
    shared: [],
    call: (call) => sdkCommand(clientModule, service, call),
  };
}
