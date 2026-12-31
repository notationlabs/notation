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
 * Returns the target of an HTTPS, SVCB or NAPTR record in lower case and
 * Punycode, with a dot at its end. Cloudflare adds the dot, but doesn't change
 * the case or convert the name to Punycode. The conversion is made here,
 * because a name with characters outside ASCII doesn't work in DNS.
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
 * `\195` for a byte that isn't printable ASCII, a character of `special` after
 * a backslash, or the character alone. In the input, a backslash can stand
 * before any character.
 */
function escapedBytes(text: string, special = '"\\'): string[] {
  return [...text.matchAll(/\\(\d{3})|\\?([^])/gu)]
    .flatMap(([, code, char]) =>
      code ? [Number(code)] : [...Buffer.from(char!)],
    )
    .map((byte) => {
      if (byte < 0x20 || byte > 0x7e) {
        return `\\${String(byte).padStart(3, "0")}`;
      }
      const char = String.fromCharCode(byte);
      return special.includes(char) ? `\\${char}` : char;
    });
}

/** Returns the text of a CAA value or a URI target. */
export function storedCharacterString(text: string): string {
  return escapedBytes(text).join("");
}

/** The most bytes that one quoted string of a TXT record can have. */
const STRING_MAX_BYTES = 255;

/**
 * Returns the content of a TXT record. Content that starts and ends with a
 * quote is read as in a zone file. Its strings and words become quoted strings
 * with one space between them, and a string that is too long for DNS becomes
 * several. Other content only loses its outer spaces. Returns `undefined` for
 * content that Cloudflare refuses, because it starts and ends with a quote but
 * isn't valid in a zone file, or has only empty strings.
 */
export function storedText(content: string): string | undefined {
  const text = content.trim();
  if (!/^"[^]*"$/.test(text)) return text;
  // A quoted string, a word without quotes, or what stands between them. A `;`
  // outside quotes starts a comment, so it doesn't match. Cloudflare refuses a
  // line break between two strings, but the result has a space in its place.
  const part =
    /"((?:[^"\\]|\\[^])*)"|((?:[^ \t\r\n"\\;()]|\\[^])+)|[ \t\r\n]+|[()]/y;
  const strings: string[] = [];
  let openParentheses = 0;
  while (part.lastIndex < text.length) {
    const match = part.exec(text);
    if (!match) return undefined;
    if (match[0] === "(") openParentheses++;
    if (match[0] === ")" && --openParentheses < 0) return undefined;
    const string = match[1] ?? match[2];
    if (string === undefined) continue;
    const bytes = escapedBytes(string);
    // The loop runs once for an empty string, which Cloudflare keeps.
    let start = 0;
    do {
      strings.push(bytes.slice(start, start + STRING_MAX_BYTES).join(""));
      start += STRING_MAX_BYTES;
    } while (start < bytes.length);
  }
  if (openParentheses > 0 || strings.every((string) => string === "")) {
    return undefined;
  }
  return strings.map((string) => `"${string}"`).join(" ");
}

/**
 * Returns the key and the value of each service parameter of an HTTPS or SVCB
 * record, with the values as Cloudflare stores them. Returns `undefined` for
 * text that isn't a list of parameters.
 */
export function parseServiceParams(
  params: string,
): [key: string, value: string][] | undefined {
  const param =
    /([^\s="]+)(?:=(?:"((?:[^"\\]|\\[^])*)"|((?:[^\s"\\]|\\[^])*)))?(?:\s+|$)/y;
  const text = params.trim();
  const parsed: [string, string][] = [];
  while (param.lastIndex < text.length) {
    const match = param.exec(text);
    if (!match) return undefined;
    const [, key = "", quoted, bare] = match;
    parsed.push([key, storedServiceValue(key, quoted ?? bare ?? "")]);
  }
  return parsed;
}

function storedServiceValue(key: string, value: string): string {
  if (key === "ipv6hint") return value.split(",").map(storedIPv6).join(",");
  if (key === "port") return value.replace(/^0+(?=\d)/, "");
  // A key without a name, such as `key65333`, can have any bytes as its value.
  if (/^key\d+$/.test(key)) return escapedBytes(value, '"\\ ;').join("");
  return value;
}

/**
 * Returns the service parameters of an HTTPS or SVCB record, each as
 * `key="value"` and with one space between them. Text that isn't a list of
 * parameters is returned as it is, for Cloudflare to refuse.
 */
export function storedServiceParams(params: string): string {
  const parsed = parseServiceParams(params);
  if (!parsed) return params.trim();
  return parsed.map(([key, value]) => `${key}="${value}"`).join(" ");
}

/** Rounds an altitude in metres to the centimetre, as Cloudflare stores it. */
export function altitudeOf(read: number): number {
  // A read returns 10.1 as 10.10000000000582.
  return Math.round(read * 100) / 100;
}
