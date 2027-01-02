import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { ErrorKind } from "@notation/blueprints-core";

type Entry = {
  kind: ErrorKind;
  code?: string;
  message?: string;
  calls?: string[];
};

/** The parts of an error of a Blueprints client that this module uses. */
type Failure = {
  call: string;
  code?: string;
  status?: number;
  matched?: unknown;
};

/**
 * What AWS answers about a missing resource where the blueprint has another
 * error, for each service and call. Each code also has other meanings, so the
 * message must match too. AWS gave these answers when it was asked for names
 * and IDs that don't exist.
 */
const MISSING: Record<
  string,
  Record<string, [code: string, message: RegExp]>
> = {
  athena: {
    GetNamedQuery: [
      "InvalidRequestException",
      /^NamedQuery: \S+ does not exist/,
    ],
  },
  "auto-scaling": {
    DescribePolicies: ["ValidationError", /^Group .+ not found/],
    DescribeScheduledActions: ["ValidationError", /^Group .+ not found/],
  },
  batch: {
    DescribeConsumableResource: ["ClientException", /^arn:\S+ does not exist/],
  },
  ec2: {
    DescribeIpamPools: ["InvalidIpamPoolId.NotFound", /does not exist/],
    DescribeIpams: ["InvalidIpamId.NotFound", /does not exist/],
    DescribeVpcEndpointConnectionNotifications: [
      "InvalidConnectionNotification",
      /^Connection notification \S+ not found/,
    ],
  },
  sagemaker: {
    DescribeProcessingJob: [
      "ValidationException",
      /^Could not find requested job with name/,
    ],
  },
  // The apostrophe differs between the calls.
  transcribe: {
    GetCallAnalyticsCategory: ["BadRequestException", /couldn.t be found/],
    GetMedicalVocabulary: ["BadRequestException", /couldn.t be found/],
    GetVocabulary: ["BadRequestException", /couldn.t be found/],
    GetVocabularyFilter: ["BadRequestException", /couldn.t be found/],
  },
};

/**
 * The codes of a request that AWS refused because the account sent too many.
 * Any call can get one, but many blueprints don't list it. Codes that can also
 * mean a quota or a conflict, such as `LimitExceededException`, are left out.
 */
const THROTTLED = new Set([
  "EC2ThrottledException",
  "RequestLimitExceeded",
  "RequestThrottled",
  "RequestThrottledException",
  "SlowDown",
  "ThrottledException",
  "Throttling",
  "ThrottlingException",
  "TooManyRequestsException",
]);

const entriesOf = new Map<string, Entry[]>();

/**
 * Sets what an error of a Blueprints client means, if the client doesn't know
 * it because the status or the ending of the code differs from the blueprint,
 * or because the blueprint doesn't list a code for too many requests.
 *
 * The blueprints take the status from AWS's documentation, and the client only
 * recognises an error with the same code and status. But DAX, MemoryDB and
 * other services with a JSON protocol answer with 400 where the documentation
 * says 404, and OpenSearch answers with 404 where it says 409. The blueprints of
 * RDS, Neptune, Redshift and CloudFormation have codes such as `ClusterNotFound`
 * where the SDK has `ClusterNotFoundFault`. Without this, deploy would take a
 * missing resource for a failure and could never create it.
 */
export function matchByCode(service: string, error: unknown): void {
  const failure = error as Failure | undefined;
  const [code, message] = MISSING[service]?.[failure?.call ?? ""] ?? [];
  if (
    error instanceof Error &&
    code === failure?.code &&
    message?.test(error.message)
  ) {
    failure!.matched = { kind: "not found", code };
    return;
  }
  if (
    error instanceof Error &&
    failure?.code &&
    failure.matched === undefined &&
    THROTTLED.has(failure.code)
  ) {
    failure.matched = { kind: "retry", code: failure.code };
    return;
  }
  if (
    !(error instanceof Error) ||
    !failure?.code ||
    !failure.status ||
    failure.status >= 500 ||
    failure.matched !== undefined
  ) {
    return;
  }
  const ofCall = blueprintErrors(service).filter(
    ({ code, calls }) => code && calls?.includes(failure.call),
  );
  const exact = ofCall.filter(({ code }) => code === failure.code);
  const entries = exact.length
    ? exact
    : ofCall.filter(({ code }) => stem(code!) === stem(failure.code!));
  // The error stays unknown if the meaning of its code depends on its status or
  // message. Deploy could otherwise take an existing resource for a missing one.
  const [entry] = entries;
  if (
    entry &&
    entries.every(({ kind, message }) => kind === entry.kind && !message)
  ) {
    failure.matched = entry;
  }
}

const stem = (code: string) => code.replace(/(Fault|Exception)$/, "");

/** Returns the errors of all blueprints of a service. */
function blueprintErrors(service: string): Entry[] {
  const known = entriesOf.get(service);
  if (known) return known;
  let entries: Entry[] = [];
  try {
    const name = `@notation/blueprints-aws-${service}`;
    const load = createRequire(import.meta.resolve(name));
    const folder = dirname(load.resolve(`${name}/package.json`));
    entries = readdirSync(folder)
      .filter((file) => file.endsWith(".json") && file !== "package.json")
      .flatMap((file) => (load(`${name}/${file}`).errors ?? []) as Entry[]);
  } catch {
    // A bundle doesn't have the files. The error then stays unknown.
  }
  entriesOf.set(service, entries);
  return entries;
}
