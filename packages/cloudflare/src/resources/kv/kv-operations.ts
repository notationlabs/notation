import * as v from "valibot";
import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type DefineResourceMeta,
  type ResourceOperationContext,
  type ResolvedDependencies,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToCreatedError,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/api/errors";
import { cloudflare, CloudflareApiError, segment } from "src/api/client";
import { kv } from "src/api/kv";
import type { KVNamespaceInstance } from "./kv-namespace";

export type KVKey = { AccountId: string; NamespaceId: string; Key: string };

export type KVKeyDependencies = {
  namespace: KVNamespaceInstance;
};

/** The `resource()` meta of a class that stores a value in one KV key. */
export const kvResourceMeta = (className: string): DefineResourceMeta => ({
  type: `cloudflare/kv/${className}`,
  provider: "@notation/cloudflare/resources",
  deletes: false,
  readLag: 60,
  // A param that forces a replace changes the key, the namespace or the
  // account, so the new key never collides with the old one.
  replaceCreatesFirst: true,
});

/**
 * The printable ASCII characters that Cloudflare percent-encodes in a key's
 * path. Cloudflare encodes the key itself, whatever the client sent.
 */
const ENCODED_ASCII = new Set(' `"#%/<>?\\^{}');

/** Returns the length of a key as Cloudflare counts it in the URL's path. */
function percentEncodedLength(key: string): number {
  let length = 0;
  for (const char of key) {
    const code = char.codePointAt(0)!;
    if (code >= 0x80) {
      const utf8Bytes = code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      length += 3 * utf8Bytes;
    } else if (code < 0x20 || code === 0x7f || ENCODED_ASCII.has(char)) {
      // A control character counts as 3, as the blueprint
      // `cloudflare/kv/value` 1.3.3 records. A NUL, a LF and a CR also count
      // as 3 here, but Cloudflare refuses them, and so does the key's check.
      length += 3;
    } else {
      length += 1;
    }
  }
  return length;
}

/** The schema items that locate a class's KV key. */
export const kvKeyParams = {
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  NamespaceId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /**
   * The key's name, 1 to 512 bytes once percent-encoded, as Cloudflare
   * counts it in the URL, and not `.` or `..`. A non-ASCII character is 3
   * bytes for each of its UTF-8 bytes, so `é` is 6 and `😀` is 12. A space,
   * a backtick and each of `"`, `#`, `%`, `/`, `<`, `>`, `?`, `\`, `^`, `{`
   * and `}` is 3. Any other printable ASCII character, such as `+` or `&`,
   * is 1. A control character other than a NUL, a line feed or a carriage
   * return is 3. Cloudflare refuses a NUL, a line feed and a carriage return
   * in the calls that read, write and delete a key. A change writes the new
   * key, then deletes the old key at the end of the deploy. If the new key
   * already exists, the deploy fails and the old key stays as it was.
   */
  Key: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.minLength(1),
      v.check(
        (key) => !/[\0\n\r]/.test(key),
        "A KV key can't contain a NUL, a line feed or a carriage return, which Cloudflare refuses",
      ),
      v.check(
        (key) => percentEncodedLength(key) <= 512,
        "A KV key can be at most 512 bytes once percent-encoded, in which a character such as é is 6 bytes, and a space or / is 3",
      ),
      v.check(
        (key) => key !== "." && key !== "..",
        "A KV key can't be . or ..",
      ),
    ),
  },
} as const;

/** Takes the account and the namespace of the key from the namespace. */
export const deriveKVKeyParams = async ({
  deps,
}: {
  deps: ResolvedDependencies<KVKeyDependencies>;
}) => ({
  AccountId: deps.namespace.outputRef("AccountId"),
  NamespaceId: deps.namespace.outputRef("NamespaceId"),
});

/** How a class stores its `Value` as the text of a key. */
export type KVEncoding<V> = {
  encode(value: V): string;
  decode(text: string): V;
};

export const textEncoding: KVEncoding<string> = {
  encode: (value) => value,
  decode: (text) => text,
};

// With the default of 30 attempts, a write waits up to about 60 seconds.
// Cloudflare documents that a change can take that long, or longer, to show.
export const WRITE_CHECK_INTERVAL_MS = 2_000;

const KEY_NOT_FOUND = "10009";
const NAMESPACE_NOT_FOUND = "10013";

// UTF-8 text, with a leading byte order mark kept as part of the value.
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

const keyRequest = (key: KVKey) => ({
  account_id: key.AccountId,
  namespace_id: key.NamespaceId,
  key_name: key.Key,
});

const putRequest = (key: KVKey, text: string) => ({
  ...keyRequest(key),
  value: encoder.encode(text),
});

/** Thrown while the KV calls answer that the namespace doesn't exist. */
export class NamespaceNotFound extends Error {}

/**
 * Returns the text of the key, or `undefined` when the namespace has no such
 * key. Throws `NamespaceNotFound` when the KV calls don't find the
 * namespace. Throws what `mapToError` returns for any other error.
 */
async function getText(
  key: KVKey,
  mapToError: (error: unknown) => unknown,
): Promise<string | undefined> {
  try {
    const { body } = await kv.getValue(keyRequest(key));
    return decoder.decode(body);
  } catch (error) {
    const known = matchError(error, kv.getValue);
    if (known?.kind === "not found" && known.code === KEY_NOT_FOUND) {
      return undefined;
    }
    if (known?.kind === "not found" && known.code === NAMESPACE_NOT_FOUND) {
      throw new NamespaceNotFound(undefined, { cause: error });
    }
    throw mapToError(error);
  }
}

/**
 * Returns whether the namespace has the key. Throws `NamespaceNotFound` when
 * the KV calls don't find the namespace.
 */
export async function keyExists(key: KVKey): Promise<boolean> {
  // The key list shows a write or a delete at once, while a read can return
  // an older answer for about a minute. A read that found no key is also
  // cached, and would hide this create's own write from `confirmWrite` for up
  // to a minute.
  let cursor: string | undefined;
  do {
    let page;
    try {
      page = await kv.listKeys({
        account_id: key.AccountId,
        namespace_id: key.NamespaceId,
        prefix: key.Key,
        cursor,
      });
    } catch (error) {
      const known = matchError(error, kv.listKeys);
      if (known?.code === NAMESPACE_NOT_FOUND) {
        throw new NamespaceNotFound(undefined, { cause: error });
      }
      throw mapToStandardError(error, { known });
    }
    if (page.result.some((listed) => listed.name === key.Key)) return true;
    cursor = page.result_info.cursor || undefined;
  } while (cursor);
  return false;
}

/**
 * Reads the key until it returns the written text. KV is eventually
 * consistent, so the read can return an older value, or no value for a new
 * key. Until the read returns the text, this throws a pending error with
 * `Written` in its callback context, and the reconciler calls the operation
 * again. The next attempt only reads.
 *
 * Without the wait, the read that the reconciler makes after a create could
 * find no key and fail the deploy, and the read after an update could record
 * the old value in the outputs.
 *
 * If the read never returns the written text, a create fails and keeps its
 * "creating" record, as the key stays in KV with the written text. The next
 * deploy reads the key and records it.
 */
async function confirmWrite(
  className: string,
  key: KVKey,
  text: string,
  mapToError: (error: unknown) => unknown,
): Promise<void> {
  const stored = await getText(key, mapToError);
  if (stored !== text) {
    throw new ResourceOperationPendingError(
      `The KV key ${JSON.stringify(key.Key)} of the ${className} doesn't return the written value yet. If it still doesn't after about a minute, something else, such as a Worker, may be writing the key.`,
      {
        retryAfterMs: WRITE_CHECK_INTERVAL_MS,
        callbackContext: { Written: true },
      },
    );
  }
}

const keyTakenMessage = (className: string, key: KVKey) =>
  `The KV namespace ${key.NamespaceId} in the Cloudflare account ${key.AccountId} already has the key ${JSON.stringify(key.Key)}. Give this ${className} another key, or delete the existing key and deploy again. If a previous deploy failed partway, the key may be the one it wrote, so check it before you delete it.`;

/**
 * The operations of a resource that stores its `Value` param in one KV key,
 * as the text that `encoding` gives. `className`, such as `KVValue`, names
 * the resource in messages.
 *
 * Create fails when the key already exists, rather than overwrite it. Read
 * decodes the stored text. Delete deletes the key.
 */
export function kvOperations<V>(className: string, encoding: KVEncoding<V>) {
  return {
    // Check the key list first, so that create doesn't overwrite a key that
    // existed before. An attempt after this create's own write skips the
    // check, because it would find that write. The check's errors go to
    // `mapToStandardError`, not the create's mapper, because the write hasn't
    // been made when the check throws.
    create: async (
      params: KVKey & { Value: V },
      context?: ResourceOperationContext,
    ): Promise<void> => {
      const text = encoding.encode(params.Value);
      let written = Boolean(context?.Written);
      try {
        if (!written) {
          if (await keyExists(params)) {
            throw new Error(keyTakenMessage(className, params));
          }
          try {
            // The generated client retries a 429 inside PUT, skipping keyExists.
            const { AccountId, NamespaceId, Key } = params;
            const body = new FormData();
            body.append("value", new Blob([text]));
            await cloudflare(
              "PUT",
              `/accounts/${segment(AccountId)}/storage/kv/namespaces/${segment(NamespaceId)}/values/${segment(Key)}`,
              body,
            );
          } catch (error) {
            if (
              error instanceof CloudflareApiError &&
              error.status === 404 &&
              error.hasCode(Number(NAMESPACE_NOT_FOUND))
            ) {
              throw new NamespaceNotFound(undefined, { cause: error });
            }
            throw mapToStandardCreateError(error);
          }
          written = true;
        }
        await confirmWrite(className, params, text, mapToCreatedError);
      } catch (error) {
        if (!(error instanceof NamespaceNotFound)) throw error;
        // The blueprint `cloudflare/kv/value` 1.3.3 records that a new
        // namespace can refuse the key calls with 404 10013 for about 21
        // seconds after its create, in a soak of 960 namespaces. A retry
        // every 2 seconds, with the reconciler's default of 30 attempts,
        // waits about a minute, which covers it.
        throw new ResourceOperationPendingError(
          `The KV namespace ${params.NamespaceId} in the Cloudflare account ${params.AccountId} isn't found yet. If it is still missing after about a minute, it may have been deleted outside notation.`,
          {
            retryAfterMs: WRITE_CHECK_INTERVAL_MS,
            cause: error.cause,
            ...(written ? { callbackContext: { Written: true } } : {}),
          },
        );
      }
    },

    read: async (key: KVKey): Promise<KVKey & { Value: V }> => {
      let text: string | undefined;
      try {
        text = await getText(key, mapToStandardError);
      } catch (error) {
        if (!(error instanceof NamespaceNotFound)) throw error;
      }
      if (text === undefined) {
        throw new ResourceNotFoundError("KV key was not found");
      }
      return { ...key, Value: encoding.decode(text) };
    },

    // A write replaces the whole key, so metadata or an expiry that the key
    // was given outside notation is removed.
    update: async (
      key: KVKey,
      _patch: unknown,
      params: { Value: V },
      _state: unknown,
      context?: ResourceOperationContext,
    ): Promise<void> => {
      const text = encoding.encode(params.Value);
      if (!context?.Written) {
        try {
          await kv.putValue(putRequest(key, text));
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      try {
        await confirmWrite(className, key, text, mapToStandardError);
      } catch (error) {
        if (!(error instanceof NamespaceNotFound)) throw error;
        throw mapToStandardError(error.cause);
      }
    },

    // Cloudflare deletes a missing key without an error. The namespace may
    // be gone, with its keys, when it was replaced or deleted before the key.
    delete: async (key: KVKey): Promise<void> => {
      try {
        await kv.deleteValue(keyRequest(key));
      } catch (error) {
        const known = matchError(error, kv.deleteValue);
        if (known?.kind === "not found" && known.code === NAMESPACE_NOT_FOUND) {
          return;
        }
        throw mapToStandardError(error, { known });
      }
    },
  };
}
