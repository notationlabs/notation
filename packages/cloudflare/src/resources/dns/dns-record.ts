import { isDeepStrictEqual } from "node:util";
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetRecordOutput } from "@notation/blueprints-cloudflare/dns";
import {
  values,
  type RecordType,
} from "@notation/blueprints-cloudflare/dns/record";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { dns } from "src/api/dns";
import { zones } from "src/api/zones";
import {
  contentSchemas,
  dataSchema,
  dataSchemas,
  type DNSRecordData,
} from "./record-data";
import { altitudeOf, storedHostName } from "./stored-form";

export type { DNSRecordData };

export type DNSRecordKey = { ZoneId: string; RecordId: string };

export type DNSRecordUpdateParams = {
  RecordName: string;
  Content?: string;
  Data?: DNSRecordData;
  Priority?: number;
  Ttl?: number;
  Proxied?: boolean;
  Comment?: string;
};

export type DNSRecordCreateParams = DNSRecordUpdateParams & {
  ZoneId: string;
  Type: RecordType;
};

export type DNSRecordSchema = {
  Key: DNSRecordKey;
  CreateParams: DNSRecordCreateParams;
  UpdateParams: DNSRecordUpdateParams;
  ReadResult: {};
};

const dnsRecord = resource<DNSRecordSchema>({
  type: "cloudflare/dns/DNSRecord",
  provider: "@notation/cloudflare/resources",
  deletes: false,
});

const dnsRecordSchema = dnsRecord.defineSchema({
  /** The ID of the zone that has the record. */
  ZoneId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  RecordId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  // Immutable, because Cloudflare has deprecated the update of a type:
  // https://developers.cloudflare.com/fundamentals/api/reference/deprecations/#2026-01-23
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.type),
  },
  /**
   * The whole name, with the zone's name at its end, such as
   * `www.example.com`. `*` as the first label makes a wildcard.
   */
  RecordName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.nonEmpty()),
  },
  /**
   * The value of an A, AAAA, CNAME, MX, NS, OPENPGPKEY, PTR or TXT record,
   * such as an IP address or a host name. The other types take `Data`.
   */
  Content: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.trim(), v.nonEmpty()),
  },
  /**
   * The parts of a record whose type doesn't take `Content`. For example, a
   * CAA record takes `{ flags: 0, tag: "issue", value: "letsencrypt.org" }`.
   */
  Data: { propertyType: "param", presence: "optional", value: dataSchema },
  /**
   * The priority of an MX or URI record, where lower is preferred. SRV, HTTPS
   * and SVCB records have their priority in `Data`.
   */
  Priority: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(65535)),
  },
  /**
   * How long resolvers keep the record, in seconds: 1 for automatic, or from
   * 60 to 86400. An Enterprise zone allows 30. A proxied record is always
   * automatic.
   */
  Ttl: {
    propertyType: "param",
    presence: "optional",
    default: 1,
    value: v.pipe(
      v.number(),
      v.integer(),
      v.check(
        (ttl) => ttl === 1 || (ttl >= 30 && ttl <= 86400),
        "Ttl must be 1 for automatic, or from 60 to 86400 seconds. An Enterprise zone allows 30.",
      ),
    ),
  },
  /**
   * Whether Cloudflare answers with its own addresses, and passes the traffic
   * on to `Content`. For A, AAAA and CNAME records.
   */
  Proxied: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /**
   * A note, which isn't in DNS answers. At most 100 characters on a Free zone
   * and 500 on other plans, on one line.
   */
  Comment: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: v.pipe(
      v.string(),
      v.check(
        (comment) => [...comment].length <= 500,
        "Comment can be at most 500 characters.",
      ),
      v.regex(/^[^\r\n]*$/, "Comment can't have a line break."),
    ),
  },
} as const);

const takesData = (type: RecordType): type is keyof typeof dataSchemas =>
  type in dataSchemas;

/**
 * Returns why the params don't fit the record's type, or `undefined` when they
 * do. The reason follows the record's name in the error, such as
 * `needs Content`.
 */
function misplacedParam(
  type: RecordType,
  config: Partial<DNSRecordCreateParams>,
): string | undefined {
  const [value, other] = takesData(type)
    ? (["Data", "Content"] as const)
    : (["Content", "Data"] as const);
  if (config[value] === undefined) return `needs ${value}`;
  if (config[other] !== undefined) return `can't have ${other}. Set ${value}`;

  const hasPriority = type === "MX" || type === "URI";
  if (hasPriority && config.Priority === undefined) return "needs Priority";
  if (!hasPriority && config.Priority !== undefined) {
    return takesData(type) && "priority" in dataSchemas[type].entries
      ? "can't have Priority. Set priority in Data"
      : "can't have Priority";
  }

  if (config.Proxied && !["A", "AAAA", "CNAME"].includes(type)) {
    return "can't be proxied";
  }
  if (config.Proxied && (config.Ttl ?? 1) !== 1) {
    return "is proxied, so its TTL is always automatic. Remove Ttl, or set it to 1";
  }
  return undefined;
}

/**
 * Checks the params together. Returns the ones that Cloudflare rewrites, in the
 * form that a read returns.
 */
function storedParams(
  config: Partial<DNSRecordCreateParams>,
): Partial<DNSRecordUpdateParams> {
  const type = config.Type;
  // The schema reports a missing param and an unknown type.
  if (!type || !values.type.includes(type) || !config.RecordName) return {};

  const fail = (reason: string): never => {
    throw new Error(`The ${type} record ${config.RecordName} ${reason}.`);
  };
  const misplaced = misplacedParam(type, config);
  if (misplaced) return fail(misplaced);

  const parsed = takesData(type)
    ? v.safeParse(dataSchemas[type], config.Data)
    : v.safeParse(contentSchemas[type], config.Content);
  if (!parsed.success) {
    const issues = parsed.issues.map((issue) => {
      const path = v.getDotPath(issue);
      return path ? `${path}: ${issue.message}` : issue.message;
    });
    return fail(
      `has invalid ${takesData(type) ? "Data" : "Content"}. ${issues.join(" ")}`,
    );
  }
  return {
    RecordName: storedHostName(config.RecordName),
    ...(takesData(type)
      ? { Data: parsed.output as DNSRecordData }
      : { Content: parsed.output as string }),
    ...(config.Comment !== undefined && { Comment: config.Comment.trim() }),
  };
}

const keyRequest = (key: DNSRecordKey) => ({
  zone_id: key.ZoneId,
  dns_record_id: key.RecordId,
});

// Sends the default of a param that config leaves unset, because a PATCH keeps
// what the request leaves out.
const recordRequest = (params: DNSRecordCreateParams) => ({
  type: params.Type,
  name: params.RecordName,
  content: params.Content,
  data: params.Data,
  priority: params.Priority,
  ttl: params.Ttl ?? 1,
  proxied: params.Proxied ?? false,
  comment: params.Comment ?? "",
});

const readParams = (record: GetRecordOutput) => ({
  Type: record.type,
  RecordName: record.name,
  Content: record.content,
  Data: readData(record),
  Priority: record.priority,
  Ttl: record.ttl,
  Proxied: record.proxied,
  Comment: record.comment ?? "",
});

function readData({ type, data }: GetRecordOutput): DNSRecordData | undefined {
  // The blueprint types `data` as one object with the optional members of every
  // record type, so it needs a cast.
  const parts = data as DNSRecordData | undefined;
  return type === "LOC" && parts && "altitude" in parts
    ? { ...parts, altitude: altitudeOf(parts.altitude) }
    : parts;
}

/**
 * Returns the ID of the record with the name, type, value and priority of
 * `params`. A zone can't have two such records, even when their other params
 * differ.
 */
async function findIdentical(
  params: DNSRecordCreateParams,
): Promise<string | undefined> {
  try {
    const { result } = await dns.listRecords({
      zone_id: params.ZoneId,
      name: { exact: params.RecordName },
      type: params.Type,
      per_page: 5000,
    });
    return result.find((record) => {
      const read = readParams(record);
      return (["Content", "Data", "Priority"] as const).every(
        (name) =>
          params[name] === undefined ||
          isDeepStrictEqual(read[name], params[name]),
      );
    })?.id;
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/**
 * Throws unless `RecordName` ends with the zone's name. Cloudflare would
 * otherwise add the zone's name, or read `@` as the zone itself. An update with
 * a mistyped name would then move a live record to a name that nobody uses.
 */
async function checkName({ ZoneId, RecordName }: DNSRecordCreateParams) {
  let zone: string;
  try {
    zone = storedHostName((await zones.getZone({ zone_id: ZoneId })).name!);
  } catch (error) {
    throw mapToStandardError(error);
  }
  if (RecordName === zone || RecordName.endsWith(`.${zone}`)) return;
  throw new Error(
    `The name ${RecordName} isn't in the Cloudflare zone ${zone}. RecordName must end with the zone's name, such as www.${zone}, or be ${zone} for the zone itself.`,
  );
}

const alreadyExists = (params: DNSRecordCreateParams) =>
  `The Cloudflare zone ${params.ZoneId} already has an identical ${params.Type} record for ${params.RecordName}. Deploy doesn't take over a record that it didn't create. Delete that record, then deploy again. If an earlier deploy stopped partway, it may have created the record.`;

/**
 * A DNS record of a Cloudflare zone. Create fails when the zone already has an
 * identical record, or one that can't exist beside it, such as a CNAME record
 * of the same name. Deploy never takes over a record that it didn't create,
 * because a later destroy would then delete a record that something else needs.
 *
 * A change of `Type` or `ZoneId` replaces the record. Deploy deletes the old
 * record first, so the name has no answer until the new record exists. Every
 * other change updates the record in place.
 *
 * Deploy converts the name and the value to the form that Cloudflare stores,
 * such as a host name in lower case without a dot at its end. When a record
 * was changed outside notation, deploy sets it back to the config. Deploy
 * doesn't change the record's tags and settings.
 *
 * Follows the blueprint `cloudflare/dns/record` at version 1.2.0.
 */
export const DNSRecord = dnsRecordSchema.defineOperations({
  // There is no `find`, because deploy takes over whatever `find` returns, even
  // a record that it didn't create. Instead, `create` looks for the record
  // itself when the outcome of its call is unknown. It found no identical
  // record before the call, so it treats one that it finds afterwards as its
  // own.
  create: async (params) => {
    await checkName(params);
    if (await findIdentical(params)) throw new Error(alreadyExists(params));
    try {
      const { id } = await dns.createRecord({
        zone_id: params.ZoneId,
        ...recordRequest(params),
      });
      return { RecordId: id };
    } catch (error) {
      const known = matchError(error, dns.createRecord);
      if (known?.code === "81058") {
        throw new Error(alreadyExists(params), { cause: error });
      }
      const mapped = mapToStandardCreateError(error, { known });
      if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
      const created = await findIdentical(params).catch(() => undefined);
      if (!created) throw mapped;
      return { RecordId: created };
    }
  },

  read: async (key) => {
    try {
      return { ...key, ...readParams(await dns.getRecord(keyRequest(key))) };
    } catch (error) {
      const known = matchError(error, dns.getRecord);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("DNS record was not found");
  },

  update: async (key, patch, params) => {
    if (patch.RecordName !== undefined) await checkName(params);
    try {
      await dns.updateRecord({ ...keyRequest(key), ...recordRequest(params) });
    } catch (error) {
      const known = matchError(error, dns.updateRecord);
      if (known?.code === "81058") {
        throw new Error(
          `The Cloudflare zone ${params.ZoneId} already has another ${params.Type} record for ${params.RecordName} with this value. If your code removes or changes that record, deploy that change first.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  delete: async (key) => {
    try {
      await dns.deleteRecord(keyRequest(key));
    } catch (error) {
      const known = matchError(error, dns.deleteRecord);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },

  // The type of config leaves out each param that is in the return type, so the
  // cast keeps them.
  deriveParams: ({ config }) => storedParams(config) as {},
});

export type DNSRecordInstance = InstanceType<typeof DNSRecord>;
