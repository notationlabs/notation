import * as v from "valibot";
import { values } from "@notation/blueprints-cloudflare/dns/record";
import {
  altitudeOf,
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
const upperCaseHex = v.pipe(v.string(), v.toUpperCase());

/** The content of each type of record that has `Content`. */
export const contentSchemas = {
  A: v.pipe(v.string(), v.trim()),
  AAAA: v.pipe(v.string(), v.transform(storedIPv6)),
  CNAME: hostName,
  MX: hostName,
  NS: hostName,
  OPENPGPKEY: v.pipe(v.string(), v.trim()),
  PTR: hostName,
  TXT: v.pipe(v.string(), v.transform(storedText)),
};

const service = v.strictObject({
  /** The priority, where lower is preferred. 0 makes the record an alias. */
  priority: uint16,
  /** The host name of the service. `.` means the record's own name. */
  target: rootedHostName,
  /** The service parameters, such as `alpn="h3,h2"`. It can be empty. */
  value: v.pipe(v.string(), v.transform(storedServiceParams)),
});

const tlsCertificate = v.strictObject({
  usage: uint8,
  selector: uint8,
  matching_type: uint8,
  /** The certificate, the key or the hash of either, in hexadecimal. */
  certificate: v.string(),
});

const minutes = integer(59);
// Cloudflare rounds the seconds to three decimals, multiplies them by 1000 and
// drops the decimals that are left. It stores 1.005 as 1.004, because
// 1.005 * 1000 is 1004.9999999999999 in floating point.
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
    certificate: v.string(),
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
