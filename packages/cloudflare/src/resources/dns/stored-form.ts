import { isIPv6 } from "node:net";
import { domainToASCII } from "node:url";

// Cloudflare rewrites a record's values when it stores them. Each function
// here returns a value as a read returns it. Without them, a read would differ
// from config, and every deploy would update the record.

/** Returns a host name in lower case and Punycode, without a dot at its end. */
export function storedHostName(name: string): string {
  const lower = name.trim().toLowerCase();
  // `.` is a target of its own, which means that there is no target.
  const host = lower === "." ? lower : lower.replace(/\.$/, "");
  // `domainToASCII` also reads some ASCII names, such as `1.2`, as an IPv4
  // address, so it only gets the names that need it.
  return /[^\x00-\x7f]/.test(host) ? domainToASCII(host) || host : host;
}

/**
 * Returns a host name with a dot at its end, as Cloudflare returns the target
 * of HTTPS, SVCB and NAPTR records. Cloudflare keeps the case of these, and
 * doesn't convert them to Punycode, so a name with other characters would not
 * work in DNS.
 */
export function storedRootedHostName(name: string): string {
  const host = storedHostName(name);
  return host === "." ? host : `${host}.`;
}

/**
 * Returns an IPv6 address in its short form. Any other text is returned
 * without its outer spaces, for Cloudflare to refuse.
 */
export function storedIPv6(address: string): string {
  const text = address.trim();
  if (!isIPv6(text) || text.includes("%")) return text;
  const short = new URL(`http://[${text}]`).hostname.slice(1, -1);
  // The URL parser writes the IPv4 part of `::ffff:192.0.2.1` in hexadecimal.
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(short);
  if (!mapped) return short;
  const [high, low] = [parseInt(mapped[1]!, 16), parseInt(mapped[2]!, 16)];
  return `::ffff:${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/**
 * Returns the bytes of a DNS character string, each as Cloudflare writes it:
 * `\"`, `\\`, `\195` for a byte that isn't printable ASCII, or the character.
 * In the input, a backslash can stand before any character.
 */
function escapedBytes(text: string): string[] {
  return [...text.matchAll(/\\(\d{3})|\\?([^])/gu)]
    .flatMap(([, code, char]) =>
      code ? [Number(code)] : [...Buffer.from(char!)],
    )
    .map((byte) => {
      if (byte < 0x20 || byte > 0x7e) {
        return `\\${String(byte).padStart(3, "0")}`;
      }
      const char = String.fromCharCode(byte);
      return char === '"' || char === "\\" ? `\\${char}` : char;
    });
}

/** Returns the text of a CAA value or a URI target. */
export function storedCharacterString(text: string): string {
  return escapedBytes(text).join("");
}

/** The most bytes that one quoted string of a TXT record can have. */
const STRING_MAX_BYTES = 255;

/**
 * Returns the content of a TXT record. Text without quotes only loses its
 * outer spaces. Quoted strings get one space between them, and a string that
 * is too long for DNS becomes several.
 */
export function storedText(content: string): string {
  const text = content.trim();
  if (!/^(?:"(?:[^"\\]|\\[^])*"\s*)+$/.test(text)) return text;
  const strings: string[] = [];
  for (const [, string] of text.matchAll(/"((?:[^"\\]|\\[^])*)"/g)) {
    const bytes = escapedBytes(string!);
    // The loop runs once for an empty string, which Cloudflare keeps.
    let start = 0;
    do {
      strings.push(bytes.slice(start, start + STRING_MAX_BYTES).join(""));
      start += STRING_MAX_BYTES;
    } while (start < bytes.length);
  }
  return strings.map((string) => `"${string}"`).join(" ");
}

/**
 * Returns the service parameters of an HTTPS or SVCB record, each as
 * `key="value"` and with one space between them. Text that isn't a list of
 * parameters is returned as it is, for Cloudflare to refuse.
 */
export function storedServiceParams(params: string): string {
  const param = /([^\s="]+)(?:=(?:"((?:[^"\\]|\\[^])*)"|([^\s"]*)))?(?:\s+|$)/y;
  const text = params.trim();
  const stored: string[] = [];
  while (param.lastIndex < text.length) {
    const match = param.exec(text);
    if (!match) return text;
    const [, key, quoted, bare] = match;
    const value = quoted ?? bare ?? "";
    stored.push(
      key === "ipv6hint"
        ? `${key}="${value.split(",").map(storedIPv6).join(",")}"`
        : `${key}="${value}"`,
    );
  }
  return stored.join(" ");
}

/** Returns an altitude in metres, which Cloudflare stores in centimetres. */
export function altitudeOf(read: number): number {
  // A read returns 10.1 as 10.10000000000582.
  return Math.round(read * 100) / 100;
}
