import type {
  GetWebhookOutput,
  UpdateWebhookInput,
} from "@notation/blueprints-cloudflare/notifications";

/** The headers in config. Each map has the values by header name. */
export type WebhookHeaders = {
  Headers?: Record<string, string>;
  SecretHeaders?: Record<string, string>;
};

type StoredHeader = NonNullable<GetWebhookOutput["headers"]>[number];

/** Stands in for the value of a secret header that config doesn't have. */
const NOT_RETURNED = "(not returned)";

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Returns the headers that Cloudflare has as params. A header that is also in
 * config gets its name from there, because the blueprint doesn't say if
 * Cloudflare keeps the case. Cloudflare never returns the value of a secret
 * header, so the value in config stands for it, and a changed one isn't noticed.
 */
export function readHeaders(
  stored: StoredHeader[] = [],
  desired: WebhookHeaders = {},
): Required<WebhookHeaders> {
  const read = (secret: boolean) => {
    const wanted = Object.entries(
      (secret ? desired.SecretHeaders : desired.Headers) ?? {},
    );
    return Object.fromEntries(
      stored
        .filter((header) => (header.secret ?? false) === secret)
        .map(({ name, value = NOT_RETURNED }) => {
          const match = wanted.find(([other]) => sameName(other, name));
          if (!match) return [name, value];
          // A credential isn't a string here, and can't be compared.
          return secret || typeof match[1] !== "string"
            ? match
            : [match[0], value];
        }),
    );
  };
  return { Headers: read(false), SecretHeaders: read(true) };
}

/** Returns the headers in config as Cloudflare's list. */
export const listHeaders = ({ Headers, SecretHeaders }: WebhookHeaders) => [
  ...Object.entries(Headers ?? {}).map(([name, value]) => ({ name, value })),
  ...Object.entries(SecretHeaders ?? {}).map(([name, value]) => ({
    name,
    value,
    secret: true,
  })),
];

/**
 * Returns the headers of an update. Deploy leaves out the value of a credential
 * that didn't change since the last deploy. Cloudflare then keeps the value of
 * a secret header, so this refuses a header without a value that Cloudflare
 * doesn't have as a secret. `readStored` is called only if a value is left out.
 */
export async function updateHeaders(
  params: WebhookHeaders,
  readStored: () => Promise<StoredHeader[] | undefined>,
): Promise<UpdateWebhookInput["headers"]> {
  for (const [name, value] of Object.entries(params.Headers ?? {})) {
    if (value === undefined) {
      throw new Error(
        `The value of the header ${name} comes from a credential. Move it from Headers to SecretHeaders.`,
      );
    }
  }
  const headers = listHeaders(params);
  const kept = headers.filter(({ value }) => value === undefined);
  if (kept.length === 0) return headers;
  const stored = (await readStored()) ?? [];
  const lost = kept.find(
    ({ name }) =>
      !stored.some((header) => header.secret && sameName(header.name, name)),
  );
  if (lost) {
    throw new Error(
      `Cloudflare no longer has the secret header ${lost.name}, and deploy doesn't send a value that didn't change. Remove the header from SecretHeaders and deploy, then add it again.`,
    );
  }
  return headers;
}
