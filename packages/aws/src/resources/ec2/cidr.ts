import * as v from "valibot";

/**
 * Returns an address range as EC2 stores it, or undefined if it isn't one. EC2
 * clears the bits after the prefix, so it stores 10.0.0.7/16 as 10.0.0.0/16.
 */
export function canonicalCidr(cidr: string): string | undefined {
  const [, address, length] = /^([\da-f.:]+)\/(\d{1,3})$/i.exec(cidr) ?? [];
  if (!address) return undefined;
  const v6 = address.includes(":");
  const size = v6 ? 128 : 32;
  const prefix = Number(length);
  const bits = v6 ? parseV6(address) : parseV4(address);
  if (bits === undefined || prefix > size) return undefined;
  const host = BigInt(size - prefix);
  const network = (bits >> host) << host;
  return `${v6 ? formatV6(network) : formatV4(network)}/${prefix}`;
}

function parseV4(address: string): bigint | undefined {
  const parts = address.split(".");
  const valid = (part: string) => /^\d{1,3}$/.test(part) && Number(part) < 256;
  if (parts.length !== 4 || !parts.every(valid)) return undefined;
  return parts.reduce((bits, part) => (bits << 8n) | BigInt(part), 0n);
}

const formatV4 = (bits: bigint) =>
  [24n, 16n, 8n, 0n].map((shift) => (bits >> shift) & 255n).join(".");

// A URL stores an IPv6 address in lower case, with its longest run of zeros
// left out.
function shortV6(address: string): string | undefined {
  const url = `http://[${address}]`;
  return URL.canParse(url) ? new URL(url).hostname.slice(1, -1) : undefined;
}

function parseV6(address: string): bigint | undefined {
  const short = shortV6(address);
  if (short === undefined) return undefined;
  const [start = [], end = []] = short
    .split("::")
    .map((half) => half.split(":").filter(Boolean));
  const zeros = Array(8 - start.length - end.length).fill("0");
  return [...start, ...zeros, ...end].reduce(
    (bits, group) => (bits << 16n) | BigInt(`0x${group}`),
    0n,
  );
}

function formatV6(bits: bigint): string {
  const groups = Array.from({ length: 8 }, (_, i) =>
    ((bits >> BigInt(112 - 16 * i)) & 0xffffn).toString(16),
  );
  return shortV6(groups.join(":"))!;
}

/**
 * An address range in the form that EC2 stores. In another form, a read would
 * never return the value of the config.
 */
const cidr = (
  kind: string,
  example: string,
  isKind: (text: string) => boolean,
) =>
  v.pipe(
    v.string(),
    v.check(
      (text) => isKind(text) && canonicalCidr(text) === text,
      ({ input }) => {
        const stored = isKind(input) ? canonicalCidr(input) : undefined;
        return stored
          ? `EC2 stores ${input} as ${stored}. Use that form`
          : `Expected an ${kind} range, such as ${example}`;
      },
    ),
  );

export const ipv4Cidr = cidr("IPv4", "10.0.0.0/16", (t) => !t.includes(":"));
export const ipv6Cidr = cidr("IPv6", "2001:db8::/32", (t) => t.includes(":"));
