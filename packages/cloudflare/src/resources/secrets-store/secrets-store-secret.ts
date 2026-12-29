import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { SecretStatus } from "@notation/blueprints-cloudflare/secrets-store/secret";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { secretsStore } from "src/api/secrets-store";
import type { SecretsStoreInstance } from "./secrets-store";

/** The largest page that Cloudflare accepts for the secret list. */
const PAGE_SIZE = 100;

// A new or changed secret becomes active within seconds.
const ACTIVE_RETRY_MS = 1_000;

type SecretsStoreSecretKey = {
  AccountId: string;
  StoreId: string;
  Name: string;
};

type SecretsStoreSecretParams = SecretsStoreSecretKey & {
  /**
   * The value, from a credential of another resource, such as
   * `token.credentials.Value`. State holds a marker in its place.
   */
  Value: string;
};

export type SecretsStoreSecretSchema = {
  Key: SecretsStoreSecretKey;
  CreateParams: SecretsStoreSecretParams;
  UpdateParams: Pick<SecretsStoreSecretParams, "Value">;
  ReadResult: { SecretId: string };
};

export type SecretsStoreSecretDependencies = {
  store: SecretsStoreInstance;
};

const secretsStoreSecret = resource<SecretsStoreSecretSchema>({
  type: "cloudflare/secrets-store/SecretsStoreSecret",
  provider: "@notation/cloudflare/resources",
  deletes: "secret value",
});

const secretsStoreSecretSchema = secretsStoreSecret.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  StoreId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9_\-[\\\]^`]{1,255}$/,
        "A Secrets Store secret name must be 1 to 255 characters: ASCII letters, digits, -, _, [, \\, ], ^ and `.",
      ),
    ),
    physicalName: { maxLength: 255 },
  },
  Value: {
    propertyType: "param",
    presence: "required",
    sensitive: true,
    value: v.pipe(
      v.string(),
      v.minBytes(1, "A Secrets Store secret value can't be empty."),
      v.maxBytes(
        65_536,
        "A Secrets Store secret value can be at most 65,536 bytes in UTF-8.",
      ),
    ),
  },
  SecretId: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
} as const);

type SecretState = { id: string; status?: SecretStatus };

const storeRequest = (key: SecretsStoreSecretKey) => ({
  account_id: key.AccountId,
  store_id: key.StoreId,
});

/**
 * Returns the secret that has the key's name, or `undefined` if the store has
 * no such secret or doesn't exist. A secret with the status `deleted`
 * doesn't count.
 */
async function findSecret(
  key: SecretsStoreSecretKey,
): Promise<SecretState | undefined> {
  // `search` also matches part of a name or a comment, so each result is
  // compared with the name.
  for (let page = 1; ; page++) {
    let secrets: Array<SecretState & { name: string }>;
    try {
      ({ result: secrets } = await secretsStore.listSecrets({
        ...storeRequest(key),
        search: key.Name,
        order: "name",
        direction: "asc",
        page,
        per_page: PAGE_SIZE,
      }));
    } catch (error) {
      const known = matchError(error, secretsStore.listSecrets);
      if (known?.kind === "not found") return undefined;
      throw mapToStandardError(error, { known });
    }
    const secret = secrets.find(
      (item) => item.name === key.Name && item.status !== "deleted",
    );
    if (secret) return secret;
    if (secrets.length < PAGE_SIZE) return undefined;
  }
}

/** Returns the secret with the ID, or `undefined` if it doesn't exist. */
async function getSecret(
  key: SecretsStoreSecretKey,
  secretId: string,
): Promise<SecretState | undefined> {
  try {
    return await secretsStore.getSecret({
      ...storeRequest(key),
      secret_id: secretId,
    });
  } catch (error) {
    const known = matchError(error, secretsStore.getSecret);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

/** Sets a secret's value. The secret keeps its scopes and comment. */
async function setValue(
  key: SecretsStoreSecretKey,
  secretId: string,
  value: string,
): Promise<SecretState> {
  try {
    return await secretsStore.updateSecret({
      ...storeRequest(key),
      secret_id: secretId,
      value,
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/**
 * Writes the value to the secret that has the key's name. It creates the
 * secret, scoped to Workers, or sets the value of the existing secret.
 */
async function writeSecret(
  key: SecretsStoreSecretKey,
  value: string,
): Promise<SecretState> {
  const existing = await findSecret(key);
  if (existing) return await setValue(key, existing.id, value);
  try {
    // Cloudflare's create call takes a list of secrets, so this sends a list
    // with only this secret.
    const [created] = await secretsStore.createSecrets({
      ...storeRequest(key),
      body: [{ name: key.Name, value, scopes: ["workers"] }],
    });
    return created!;
  } catch (error) {
    const known = matchError(error, secretsStore.createSecrets);
    if (known?.kind === "already exists") {
      // Another write created the secret after the list.
      const raced = await findSecret(key);
      if (raced) return await setValue(key, raced.id, value);
    }
    throw mapToStandardCreateError(error, { known });
  }
}

/**
 * Throws a pending error, with the secret's ID in its callback context, until
 * the secret is `active`. Cloudflare makes each write `pending`, and the
 * secret `active` within seconds. After the pending error, the reconciler
 * calls the operation again, and the next attempt only reads the secret.
 */
function awaitActive(key: SecretsStoreSecretKey, secret: SecretState): void {
  if (secret.status === "active") return;
  throw new ResourceOperationPendingError(
    `The Secrets Store secret ${key.Name} isn't active yet.`,
    {
      retryAfterMs: ACTIVE_RETRY_MS,
      callbackContext: { SecretId: secret.id },
    },
  );
}

/**
 * Writes the value, or, on an attempt after a write, reads the secret that
 * the write made. A secret deleted since the write is written again.
 */
async function writeUntilActive(
  key: SecretsStoreSecretKey,
  value: string,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const written =
    typeof context?.SecretId === "string"
      ? await getSecret(key, context.SecretId)
      : undefined;
  awaitActive(key, written ?? (await writeSecret(key, value)));
}

const keyOf = (params: SecretsStoreSecretKey): SecretsStoreSecretKey => ({
  AccountId: params.AccountId,
  StoreId: params.StoreId,
  Name: params.Name,
});

/**
 * A secret in a Cloudflare Secrets Store, which holds the value of a
 * credential of another resource. Deploy names it
 * `<app>--<stage>--<id>-<instance>`. Its record holds where the secret is,
 * and never the value.
 *
 * Create writes the value. It overwrites the value of a secret that has the
 * name already, as after a create whose outcome was unknown. Update writes
 * the value when the credential has a new version. Create and update wait
 * until Cloudflare makes the secret `active`. Read finds the secret by name,
 * so a secret recreated outside notation shows as a changed `SecretId`, and
 * a deleted one as drift, which the next deploy creates again.
 *
 * Follows the blueprint `cloudflare/secrets-store/secret` at version 1.4.0.
 */
export const SecretsStoreSecret = secretsStoreSecretSchema
  .defineOperations({
    create: async (params, context) => {
      await writeUntilActive(keyOf(params), params.Value, context);
    },

    read: async (key) => {
      const secret = await findSecret(key);
      if (!secret) {
        throw new ResourceNotFoundError("No secret in the store has the name");
      }
      return { ...key, SecretId: secret.id };
    },

    // `Value` is undefined unless the credential has a new version.
    update: async (key, patch, _params, _state, context) => {
      if (patch.Value === undefined) return;
      await writeUntilActive(key, patch.Value, context);
    },

    // The ID is looked up by name each time, because an ID in a record goes
    // stale when the secret is deleted and created again outside a deploy.
    delete: async (key) => {
      const secret = await findSecret(key);
      if (!secret) return;
      try {
        await secretsStore.deleteSecret({
          ...storeRequest(key),
          secret_id: secret.id,
        });
      } catch (error) {
        const known = matchError(error, secretsStore.deleteSecret);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<SecretsStoreSecretDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.store.outputRef("AccountId"),
    StoreId: deps.store.outputRef("StoreId"),
  }));

export type SecretsStoreSecretInstance = InstanceType<
  typeof SecretsStoreSecret
>;
