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
  Tags?: string[];
  Settings?: DNSRecordSettings;
  PrivateRouting?: boolean;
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

const settingsSchema = v.strictObject({
  /** Answers with only IPv4 addresses. For a proxied record. */
  ipv4_only: v.optional(v.boolean()),
  /** Answers with only IPv6 addresses. For a proxied record. */
  ipv6_only: v.optional(v.boolean()),
  /** Answers with the addresses of the target. For a CNAME record. */
  flatten_cname: v.optional(v.boolean()),
});

export type DNSRecordSettings = v.InferOutput<typeof settingsSchema>;

const dnsRecord = resource<DNSRecordSchema>({
  type: "cloudflare/dns/DNSRecord",
  provider: "@notation/cloudflare/resources",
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
    value: v.pipe(v.string(), v.nonEmpty()),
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
  /** Tags such as `team:web`. A Free zone has none. */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: [],
    value: v.array(v.string()),
  },
  /** Settings of A, AAAA and CNAME records that a Free zone doesn't have. */
  Settings: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: settingsSchema,
  },
  /**
   * Whether the traffic of a proxied A or AAAA record reaches `Content` over a
   * private network. Only some accounts have it.
   */
  PrivateRouting: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
} as const);

const takesData = (type: RecordType): type is keyof typeof dataSchemas =>
  type in dataSchemas;

const isAddressOrAlias = (type: RecordType) =>
  type === "A" || type === "AAAA" || type === "CNAME";

/** Returns why Cloudflare would refuse or ignore a param of the record. */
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

  if (config.Proxied && !isAddressOrAlias(type)) return "can't be proxied";
  if (config.Proxied && (config.Ttl ?? 1) !== 1) {
    return "is proxied, so its TTL is always automatic. Remove Ttl, or set it to 1";
  }
  if (config.Settings !== undefined && !isAddressOrAlias(type)) {
    return "can't have Settings";
  }
  if (config.Settings?.flatten_cname && type !== "CNAME") {
    return "can't have flatten_cname, which is for CNAME records";
  }
  if (config.PrivateRouting && type !== "A" && type !== "AAAA") {
    return "can't have PrivateRouting";
  }
  return undefined;
}

/** Checks the params together, and returns them in the form that a read has. */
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

const recordRequest = (params: DNSRecordCreateParams) => ({
  type: params.Type,
  name: params.RecordName,
  content: params.Content,
  data: params.Data,
  priority: params.Priority,
  ttl: params.Ttl,
  proxied: params.Proxied,
  comment: params.Comment,
  tags: params.Tags,
  settings: params.Settings,
  private_routing: params.PrivateRouting,
});

// Tags, settings and private routing are left out. A Free zone can't have
// them, so the form in which Cloudflare returns them isn't tested. If it
// differed from the config, every deploy would update the record.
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
  // The blueprint's type has the members of every type. Deploy validates the
  // value that the read returns.
  const parts = data as DNSRecordData | undefined;
  return type === "LOC" && parts && "altitude" in parts
    ? { ...parts, altitude: altitudeOf(parts.altitude) }
    : parts;
}

/**
 * Returns the ID of the record that has the name, the type and the value of
 * `params`. A zone has at most one, whatever its other params are.
 */
async function findIdentical(
  params: DNSRecordCreateParams,
): Promise<string | undefined> {
  const valueOf = ({ Content, Data, Priority }: DNSRecordUpdateParams) =>
    params.Data ? { Data } : { Content, Priority };
  try {
    const { result } = await dns.listRecords({
      zone_id: params.ZoneId,
      name: { exact: params.RecordName },
      type: params.Type,
      per_page: 5000,
    });
    return result.find((record) =>
      isDeepStrictEqual(valueOf(readParams(record)), valueOf(params)),
    )?.id;
  } catch (error) {
    throw mapToStandardError(error);
  }
}

const alreadyExists = (params: DNSRecordCreateParams) =>
  `The Cloudflare zone ${params.ZoneId} already has an identical ${params.Type} record for ${params.RecordName}. Deploy doesn't take over a record that it didn't create. Delete that record, then deploy again. If an earlier deploy stopped partway, it may have created the record.`;

const wrongName = (sent: string, stored: string) =>
  `RecordName must be the whole name, with the zone's name at its end. Cloudflare read ${sent} as ${stored}. If you mean that name, set RecordName to ${stored}.`;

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
 * such as a host name in lower case without a dot at its end. It updates a
 * record that was changed outside notation back to the config, except its
 * tags, its settings and its private routing, which it doesn't compare.
 *
 * Follows the blueprint `cloudflare/dns/record` at version 1.0.0.
 */
export const DNSRecord = dnsRecordSchema.defineOperations({
  // There is no `find`, because deploy takes over what `find` returns, also
  // when the record existed before. A create whose outcome is unknown is
  // looked up here instead. The check before the create call shows that a
  // record found after it is the one that the call made.
  create: async (params) => {
    if (await findIdentical(params)) throw new Error(alreadyExists(params));
    let record: { id: string; name: string };
    try {
      record = await dns.createRecord({
        zone_id: params.ZoneId,
        ...recordRequest(params),
      });
    } catch (error) {
      const known = matchError(error, dns.createRecord);
      if (known?.code === "81058") {
        throw new Error(alreadyExists(params), { cause: error });
      }
      // Another record of the name is in the way. Cloudflare's message says
      // which type. `mapToStandardCreateError` would tell deploy to take that
      // record over.
      if (known?.kind === "already exists") {
        throw mapToStandardError(error, { known });
      }
      const mapped = mapToStandardCreateError(error, { known });
      if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
      const created = await findIdentical(params).catch(() => undefined);
      if (!created) throw mapped;
      return { RecordId: created };
    }
    if (record.name !== params.RecordName) {
      const message = wrongName(params.RecordName, record.name);
      try {
        await deleteRecord({ ZoneId: params.ZoneId, RecordId: record.id });
      } catch (error) {
        throw new Error(
          `${message} Deploy created the record ${record.id} with that name and couldn't delete it, so delete it yourself.`,
          { cause: error },
        );
      }
      throw new Error(message);
    }
    return { RecordId: record.id };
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

  // A PUT resets each member that the request leaves out, so a param that is
  // removed from config returns to its default.
  update: async (key, _patch, params) => {
    let record: { name: string };
    try {
      record = await dns.replaceRecord({
        ...keyRequest(key),
        ...recordRequest(params),
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
    if (record.name !== params.RecordName) {
      throw new Error(wrongName(params.RecordName, record.name));
    }
  },

  delete: deleteRecord,

  // The cast keeps the derived params in the type of config.
  deriveParams: ({ config }) => storedParams(config) as {},
});

async function deleteRecord(key: DNSRecordKey): Promise<void> {
  try {
    await dns.deleteRecord(keyRequest(key));
  } catch (error) {
    const known = matchError(error, dns.deleteRecord);
    if (known?.kind === "not found") return;
    throw mapToStandardError(error, { known });
  }
}

export type DNSRecordInstance = InstanceType<typeof DNSRecord>;
