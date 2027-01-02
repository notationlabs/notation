/**
 * Returns a read with its JSON documents decoded, if they are URL-encoded. A
 * document that differs from `config` only in the white space between its
 * tokens gets the text of the config, because IAM can remove that white space
 * and KMS adds its own.
 */
export function withDecodedJson<T extends object>(
  read: T,
  config: object | undefined,
  names: (keyof T & string)[],
): T {
  const decoded = { ...read };
  for (const name of names) {
    const value = read[name];
    if (typeof value !== "string") continue;
    // An encoded text has no quotes, so this one is already decoded. Decoding
    // it again could hide a difference, such as `%2F` for `/`.
    const text = value.includes('"') ? value : decodeURIComponent(value);
    const wanted = (config as Record<string, unknown> | undefined)?.[name];
    decoded[name] = (
      typeof wanted === "string" && compact(wanted) === compact(text)
        ? wanted
        : text
    ) as T[typeof name];
  }
  return decoded;
}

/**
 * Removes the white space outside the strings of a JSON text. Parsing it
 * instead would also make different numbers and repeated names equal.
 */
function compact(json: string): string {
  return json.replace(/("(?:[^"\\]|\\.)*")|[ \t\r\n]+/g, "$1");
}
