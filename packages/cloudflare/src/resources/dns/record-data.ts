import * as v from "valibot";
import { values } from "@notation/blueprints-cloudflare/dns/record";
import {
  altitudeOf,
  parseServiceParams,
  storedCharacterString,
  storedHostName,
  storedIPv6,
  storedRootedHostName,
  storedServiceParams,
  storedText,
} from "./stored-form";

// A schema here checks a value and also transforms it to the form that
// Cloudflare stores, so parsing a param gives the value that a read returns.

const integer = (max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(max));
const uint8 = integer(255);
const uint16 = integer(65535);

const hostName = v.pipe(v.string(), v.transform(storedHostName));
const rootedHostName = v.pipe(v.string(), v.transform(storedRootedHostName));
const characterString = v.pipe(v.string(), v.transform(storedCharacterString));
const hex = v.pipe(
  v.string(),
  v.regex(
    /^(?:[0-9a-f]{2})*$/i,
    "Use pairs of hexadecimal digits, without spaces.",
  ),
);
const upperCaseHex = v.pipe(hex, v.toUpperCase());

// Cloudflare removes tabs, line breaks and no-break spaces, but refuses a space.
const base64 = v.pipe(
  v.string(),
  v.transform((value) => value.replace(/[\t\n\v\r\u00a0]/g, "")),
  // Encoding the bytes again also finds a last character with spare bits, such
  // as in `AR==`, which Cloudflare refuses.
  v.check(
    (value) => Buffer.from(value, "base64").toString("base64") === value,
    "Use Base64 with its padding, without spaces.",
  ),
);

const text = v.pipe(
  v.string(),
  v.rawTransform(({ dataset, addIssue, NEVER }) => {
    const stored = storedText(dataset.value);
    if (stored !== undefined) return stored;
    addIssue({
      message:
        'Content that starts and ends with a quote must be a list of quoted strings, such as "a" "b". Close each quote and parenthesis, put a semicolon inside the quotes, and give at least one string a text.',
    });
    return NEVER;
  }),
);

/** Returns why Cloudflare refuses a service parameter, or `undefined`. */
function refusedServiceParam(key: string, value: string): string | undefined {
  if (/[A-Z]/.test(key)) return `Write the key ${key} in lower case.`;
  if (key === "port" && !(/^\d+$/.test(value) && Number(value) <= 65535)) {
    return "port must be a number from 0 to 65535.";
  }
  if (key === "ipv6hint" && /(?:^|,)::ffff:[\d.]+(?:,|$)/.test(value)) {
    return "ipv6hint can't have an IPv4-mapped address. Use ipv4hint.";
  }
  if (/[\x00-\x1f\x7f]/.test(value)) {
    return `The value of ${key} can't have a control character, such as a tab or a line break.`;
  }
  return undefined;
}

const serviceParams = v.pipe(
  v.string(),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    for (const [key, value] of parseServiceParams(dataset.value) ?? []) {
      const message = refusedServiceParam(key, value);
      if (message) addIssue({ message });
    }
  }),
  v.transform(storedServiceParams),
);

/** The content of each type of record that has `Content`. */
export const contentSchemas = {
  A: v.pipe(v.string(), v.trim()),
  AAAA: v.pipe(v.string(), v.transform(storedIPv6)),
  CNAME: hostName,
  MX: hostName,
  NS: hostName,
  OPENPGPKEY: v.pipe(v.string(), v.trim()),
  PTR: hostName,
  TXT: text,
};

const service = v.strictObject({
  /** The priority, where lower is preferred. 0 makes the record an alias. */
  priority: uint16,
  /** The host name of the service. `.` means the record's own name. */
  target: rootedHostName,
  /** The service parameters, such as `alpn="h3,h2"`. It can be empty. */
  value: serviceParams,
});

const tlsCertificate = v.strictObject({
  usage: uint8,
  selector: uint8,
  matching_type: uint8,
  /** The certificate, the key or the hash of either, in hexadecimal. */
  certificate: v.pipe(hex, v.nonEmpty()),
});

const minutes = integer(59);
// Cloudflare rounds the seconds to three decimals, and stores some values 0.001
// lower, such as 1.005 as 1.004. These are probably the values whose product
// with 1000 is below a whole number in floating point, because 1.005 * 1000 is
// 1004.9999999999999.
const seconds = v.pipe(
  v.number(),
  v.minValue(0),
  v.maxValue(59.999),
  v.check(
    (value) => Math.trunc(value * 1000) / 1000 === value,
    ({ input }) =>
      `Cloudflare can't store ${input} seconds exactly. Use at most three decimals, or a number close to it.`,
  ),
);
const metres = v.pipe(
  v.number(),
  v.minValue(0),
  v.maxValue(90000000),
  v.check(
    (value) =>
      Number(value.toPrecision(1)) === value && (value === 0 || value >= 0.01),
    ({ input }) =>
      `Cloudflare can't store ${input} metres exactly. Use a number with one digit that isn't zero, such as 0.5, 1 or 20.`,
  ),
);

/** The data of each type of record that has `Data`. */
export const dataSchemas = {
  CAA: v.strictObject({
    /** 0, or 128 to make the property critical. */
    flags: uint8,
    /** The property, such as `issue`, `issuewild` or `iodef`. */
    tag: v.string(),
    value: characterString,
  }),
  CERT: v.strictObject({
    type: uint16,
    key_tag: uint16,
    algorithm: uint8,
    /** The certificate, in Base64. */
    certificate: base64,
  }),
  DNSKEY: v.strictObject({
    flags: uint16,
    /** Always 3. */
    protocol: uint8,
    algorithm: uint8,
    /** The public key, in Base64. */
    public_key: v.string(),
  }),
  DS: v.strictObject({
    key_tag: uint16,
    algorithm: uint8,
    digest_type: uint8,
    /** The digest of the key, in hexadecimal. */
    digest: upperCaseHex,
  }),
  HTTPS: service,
  LOC: v.strictObject({
    lat_degrees: integer(90),
    lat_minutes: minutes,
    lat_seconds: seconds,
    lat_direction: v.picklist(values["data.lat_direction"]),
    long_degrees: integer(180),
    long_minutes: minutes,
    long_seconds: seconds,
    long_direction: v.picklist(values["data.long_direction"]),
    /** The altitude in metres, with at most two decimals. */
    altitude: v.pipe(
      v.number(),
      v.minValue(-100000),
      v.maxValue(42849672.95),
      v.check(
        (value) => altitudeOf(value) === value,
        "Cloudflare stores the altitude in centimetres. Use at most two decimals.",
      ),
    ),
    /** The size of the place in metres. */
    size: metres,
    precision_horz: metres,
    precision_vert: metres,
  }),
  NAPTR: v.strictObject({
    order: uint16,
    preference: uint16,
    flags: v.string(),
    service: v.string(),
    regex: v.string(),
    /** The next name to look up, or `.` when `regex` is set. */
    replacement: rootedHostName,
  }),
  SMIMEA: tlsCertificate,
  SRV: v.strictObject({
    priority: uint16,
    weight: uint16,
    port: uint16,
    target: hostName,
  }),
  SSHFP: v.strictObject({
    algorithm: uint8,
    type: uint8,
    /** The fingerprint of the key, in hexadecimal. */
    fingerprint: upperCaseHex,
  }),
  SVCB: service,
  TLSA: tlsCertificate,
  URI: v.strictObject({ weight: uint16, target: characterString }),
};

type DataSchemas = typeof dataSchemas;

/** The data of a record of any type that has `Data`. */
export type DNSRecordData = {
  [Type in keyof DataSchemas]: v.InferOutput<DataSchemas[Type]>;
}[keyof DataSchemas];

/**
 * Accepts any object. The members depend on the record's type, so they are
 * checked together with it.
 */
export const dataSchema = v.custom<DNSRecordData>(
  (value) => typeof value === "object" && value !== null,
  "Data must be an object",
);
