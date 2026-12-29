const names: Record<string, string> = { aws: "AWS", cloudflare: "Cloudflare" };

/** The provider's name, from the start of a resource ID. */
export function providerName(id: string): string {
  return names[id.split(":")[0]!] ?? "The provider";
}
