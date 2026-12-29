import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateImageRegistryInput,
  ListImageRegistriesOutput,
} from "@notation/blueprints-cloudflare/containers";
import { values } from "@notation/blueprints-cloudflare/containers/registry";
import { accountId } from "src/api/client";
import { containers } from "src/api/containers";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";

// The object is strict, so that a misspelt key fails before the request.
const authSchema = v.strictObject({
  /**
   * The Secrets Store secret that stores the private part of the credential.
   */
  private_credential: v.strictObject({
    store_id: v.string(),
    secret_name: v.string(),
  }),
  /**
   * An AWS access key ID, a Docker Hub username, or a service account email.
   */
  public_credential: v.string(),
});

type RegistryAuth = v.InferOutput<typeof authSchema>;

type ConfigurableKind = CreateImageRegistryInput["kind"];

// Cloudflare lists `default` for the account's Cloudflare registry. No call
// configures that registry, so the create's input leaves `default` out.
const configurableKinds = values.kind.filter(
  (kind): kind is ConfigurableKind => kind !== "default",
);

export type ContainerRegistrySchema = {
  Key: { AccountId: string; Domain: string };
  CreateParams: {
    AccountId: string;
    /** The registry's hostname, such as `docker.io`, without a scheme or path. */
    Domain: string;
    /** `DockerHub` for `docker.io`, `ECR` for AWS ECR, or `GAR` for Google Artifact Registry. */
    Kind: ConfigurableKind;
    Auth: RegistryAuth;
  };
  UpdateParams: {};
  ReadResult: {};
};

const containerRegistry = resource<ContainerRegistrySchema>({
  type: "cloudflare/containers/ContainerRegistry",
  provider: "@notation/cloudflare/resources",
  deletes: false,
});

const containerRegistrySchema = containerRegistry.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  // Cloudflare refuses a hostname that isn't Docker Hub's, an AWS ECR
  // registry's or a Google Artifact Registry's. The check catches a scheme or
  // a path before the request.
  Domain: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/,
        "Domain must be a lowercase hostname, such as docker.io, with no scheme or path",
      ),
    ),
  },
  Kind: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(configurableKinds),
  },
  // The private part of the credential is a reference to a Secrets Store
  // secret, not its value, so nothing here is sensitive.
  Auth: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: authSchema,
  },
} as const);

type Registry = ListImageRegistriesOutput[number];

const alreadyConfigured = (account: string, domain: string) =>
  `The Cloudflare account ${account} already has credentials for the registry ${domain}. They may come from an earlier attempt of this deploy. Delete them before notation can manage them.`;

/**
 * Gives Containers the credentials to pull images from a private registry.
 * Cloudflare can't change a registry's credentials, so a change replaces the
 * registry. The read doesn't return `Auth`, so a change made outside notation
 * to it is not seen. A delete leaves the Secrets Store secret.
 *
 * Follows the blueprint `cloudflare/containers/registry` at version 1.5.0.
 */
export const ContainerRegistry = containerRegistrySchema
  .defineOperations({
    // Check first, so that the create doesn't take over a registry that it
    // didn't make. The check's errors go to `mapToStandardError`, not the
    // create's mapper, because the create call hasn't been made when the
    // check throws.
    create: async (params) => {
      if (await findRegistry(params.AccountId, params.Domain)) {
        throw new Error(alreadyConfigured(params.AccountId, params.Domain));
      }
      try {
        await containers.createImageRegistry({
          account_id: params.AccountId,
          domain: params.Domain,
          kind: params.Kind,
          auth: params.Auth,
        });
      } catch (error) {
        // A plain error, so that deploy doesn't take the registry over. The
        // credentials may belong to something that notation doesn't manage.
        const known = matchError(error, containers.createImageRegistry);
        if (known?.kind === "already exists") {
          throw new Error(alreadyConfigured(params.AccountId, params.Domain), {
            cause: error,
          });
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key) => {
      const registry = await findRegistry(key.AccountId, key.Domain);
      if (!registry) {
        throw new ResourceNotFoundError("Container registry was not found");
      }
      return { ...key, Kind: registry.kind };
    },

    delete: async (key) => {
      try {
        await containers.deleteImageRegistry({
          account_id: key.AccountId,
          domain: key.Domain,
        });
      } catch (error) {
        const known = matchError(error, containers.deleteImageRegistry);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<{}>()
  .deriveParams(async () => ({ AccountId: accountId() }));

export type ContainerRegistryInstance = InstanceType<typeof ContainerRegistry>;

/** Returns the registry configured for `domain`, or `undefined`. */
async function findRegistry(
  account: string,
  domain: string,
): Promise<Registry | undefined> {
  // Cloudflare has no call that reads a single registry, so this lists them.
  let registries: ListImageRegistriesOutput;
  try {
    registries = await containers.listImageRegistries({ account_id: account });
  } catch (error) {
    throw mapToStandardError(error);
  }
  return registries.find((registry) => registry.domain === domain);
}
