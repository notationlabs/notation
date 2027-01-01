import type {
  GetWebhookOutput,
  UpdateWebhookInput,
} from "@notation/blueprints-cloudflare/notifications";

export type WebhookHeader = {
  /** The name of the header. It is unique in the list, ignoring case. */
  name: string;
  value: string;
  /**
   * Whether Cloudflare hides the value. Required for `Authorization` and
   * `CF-Access-Client-Secret`, and for a value from a credential.
   */
  secret?: boolean;
};

type StoredHeader = NonNullable<GetWebhookOutput["headers"]>[number];

/** Stands in for the value of a secret header that config doesn't have. */
const NOT_RETURNED = "(not returned)";

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Returns `desired` if Cloudflare has the same headers, and what it has
 * otherwise. The blueprint doesn't say if Cloudflare keeps the order of the
 * headers and the case of their names, so neither counts as a difference.
 * Cloudflare never returns the value of a secret header, so a changed one isn't
 * noticed. The value of a credential isn't a string here, and can't be compared.
 */
export function readHeaders(
  stored: StoredHeader[] = [],
  desired: WebhookHeader[] = [],
): WebhookHeader[] {
  const wanted = (name: string) =>
    desired.find((header) => sameName(header.name, name));
  const same =
    stored.length === desired.length &&
    stored.every((header) => {
      const match = wanted(header.name);
      if (!match) return false;
      const secret = header.secret ?? false;
      return (
        secret === (match.secret ?? false) &&
        (secret ||
          typeof match.value !== "string" ||
          header.value === match.value)
      );
    });
  if (same) return desired;
  return stored.map(({ name, value, secret }) => ({
    name,
    value: value ?? wanted(name)?.value ?? NOT_RETURNED,
    ...(secret && { secret }),
  }));
}

/**
 * Returns the headers of an update. Deploy leaves out the value of a credential
 * that didn't change. Cloudflare then keeps the value of a secret header, but
 * the blueprint doesn't say what it does for another header.
 */
export function updateHeaders(
  headers: (Omit<WebhookHeader, "value"> & { value?: string })[],
): UpdateWebhookInput["headers"] {
  const visible = headers.find(
    ({ value, secret }) => value === undefined && !secret,
  );
  if (visible) {
    throw new Error(
      `The value of the header ${visible.name} comes from a credential. Set secret: true for it.`,
    );
  }
  return headers;
}
