import { isIPv4, isIPv6 } from "node:net";
import { storedIPv6 } from "../dns/stored-form";

const bitsOf = (parts: string[], radix: number, width: number): bigint =>
  parts.reduce(
    (bits, part) => (bits << BigInt(width)) | BigInt(parseInt(part, radix)),
    0n,
  );

/** The 16-bit groups of an IPv6 address that `storedIPv6` returned. */
function groupsOf(address: string): string[] {
  const [head, tail] = address
    .split("::")
    .map((part) => (part ? part.split(":") : []));
  if (!tail) return head!;
  const zeros = Array<string>(8 - head!.length - tail.length).fill("0");
  return [...head!, ...zeros, ...tail];
}

/**
 * Returns an IP address or range as Cloudflare Access stores it: with a prefix
 * length, without the bits after the prefix, and with IPv6 in its short form.
 * Returns `undefined` for text that isn't an address or a range.
 *
 * Also returns `undefined` for an IPv4 address written as IPv6, such as
 * `::ffff:192.0.2.1`. Cloudflare stores that address as the range `::/32`,
 * which doesn't match a visitor with the address. With a prefix length,
 * Cloudflare stores the IPv4 range, which config can write as IPv4.
 */
export function storedIpRange(text: string): string | undefined {
  const match = /^([^/]+)(?:\/(0|[1-9]\d{0,2}))?$/.exec(text);
  if (!match) return undefined;
  const address = match[1]!;
  const v4 = isIPv4(address);
  if (!v4 && (!isIPv6(address) || address.includes("%"))) return undefined;

  const size = v4 ? 32 : 128;
  const prefix = Number(match[2] ?? size);
  if (prefix > size) return undefined;

  const short = v4 ? address : storedIPv6(address);
  if (!v4 && short.startsWith("::ffff:") && isIPv4(short.slice(7))) {
    return undefined;
  }

  const bits = v4
    ? bitsOf(short.split("."), 10, 8)
    : bitsOf(groupsOf(short), 16, 16);
  const hostBits = BigInt(size - prefix);
  const range = (bits >> hostBits) << hostBits;
  const part = (index: number, width: number) =>
    (range >> BigInt(size - width * (index + 1))) &
    ((1n << BigInt(width)) - 1n);
  const stored = v4
    ? [0, 1, 2, 3].map((index) => part(index, 8)).join(".")
    : storedIPv6(
        [0, 1, 2, 3, 4, 5, 6, 7]
          .map((index) => part(index, 16).toString(16))
          .join(":"),
      );
  return `${stored}/${prefix}`;
}
