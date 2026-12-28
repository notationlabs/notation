import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type OutputRef,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  EnableCatalogInput,
  GetCatalogOutput,
} from "@notation/blueprints-cloudflare/r2";
import {
  values,
  type CatalogJurisdiction,
  type CatalogStatus,
} from "@notation/blueprints-cloudflare/r2/catalog";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { r2 } from "src/api/r2";
import { bucketLagError } from "./bucket-lag";
import { inBucketQueue } from "./bucket-queue";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";

type R2CatalogKey = {
  AccountId: string;
  BucketName: string;
  Jurisdiction: CatalogJurisdiction;
};

type R2CatalogParams = {
  Status: CatalogStatus;
  Token?: string | null;
};

export type R2CatalogSchema = {
  Key: R2CatalogKey;
  CreateParams: R2CatalogKey & R2CatalogParams;
  UpdateParams: R2CatalogParams;
  ReadResult: { CatalogName: string; CatalogUri: string };
};

export type R2CatalogDependencies = {
  bucket: R2BucketInstance;
};

const r2Catalog = resource<R2CatalogSchema>({
  type: "cloudflare/r2/R2Catalog",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Cloudflare keeps the catalog of a deleted bucket, and a bucket created
  // again under the same name gets it.
  blocksDeleteOf: [R2Bucket.type],
});

const jurisdictionSchema = v.picklist(values.jurisdiction);

const r2CatalogSchema = r2Catalog.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  BucketName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  Jurisdiction: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: jurisdictionSchema,
  },
  /**
   * Whether the catalog serves requests. Deploy always sets it to `active`, so
   * a catalog that was disabled outside notation is enabled again.
   */
  Status: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.status),
  },
  /**
   * The Cloudflare API token with which Cloudflare maintains the catalog's
   * tables, such as by compacting them. It needs read and write permission for
   * both R2 storage and Basin Catalog. Without it, or with `null`, deploy
   * stores no token. The catalog of a bucket in the `fedramp` jurisdiction
   * requires it. Cloudflare can't remove a token once it is stored.
   */
  Token: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.nullable(
      v.pipe(v.string(), v.nonEmpty("The API token can't be empty.")),
    ),
  },
  /** The catalog's name, which Iceberg clients send as the warehouse. */
  CatalogName: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The URL of the Iceberg REST catalog. */
  CatalogUri: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

// A bucket name has at most one catalog across all jurisdictions, so only
// enable sends the jurisdiction.
const catalogRequest = (key: R2CatalogKey) => ({
  account_id: key.AccountId,
  bucket_name: key.BucketName,
});

/** Returns the catalog of the bucket name, or `undefined` if it has none. */
async function getCatalog(
  key: R2CatalogKey,
): Promise<GetCatalogOutput | undefined> {
  try {
    return await r2.getCatalog(catalogRequest(key));
  } catch (error) {
    const known = matchError(error, r2.getCatalog);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

/** Enables the catalog, and stores the token if there is one. */
async function enable(
  key: R2CatalogKey,
  token: string | null | undefined,
  mapError: typeof mapToStandardError,
): Promise<void> {
  const request: Omit<EnableCatalogInput, "credential"> = {
    ...catalogRequest(key),
    jurisdiction: key.Jurisdiction,
    ...(token && { credential: { token } }),
  };
  try {
    // The client's type requires `credential`, which Cloudflare doesn't.
    await r2.enableCatalog(request as EnableCatalogInput);
  } catch (error) {
    const known = matchError(error, r2.enableCatalog);
    // The bucket doesn't exist.
    if (known?.kind === "not found") {
      throw bucketLagError(key.BucketName, error);
    }
    throw mapError(error, { known });
  }
}

/**
 * Whether the config sets a token. `deriveParams` can't read a credential, or
 * a value that plan doesn't know yet. Its config has a getter that throws in
 * place of each, so a getter counts as a token.
 */
function hasToken(config: object): boolean {
  const token = Object.getOwnPropertyDescriptor(config, "Token");
  return Boolean(token?.get ?? token?.value);
}

/**
 * The Basin Catalog of an R2 bucket: an Apache Iceberg REST catalog, through
 * which query engines read and write tables in the bucket. Cloudflare allows
 * one only for a bucket in the `default` or `fedramp` jurisdiction, and
 * requires a `Token` in `fedramp`.
 *
 * Create fails when the bucket name already has a catalog, so a catalog that
 * was enabled elsewhere isn't deleted by a later destroy. Cloudflare deletes
 * only a catalog without namespaces and tables.
 *
 * Follows the blueprint `cloudflare/r2/catalog` at version 1.0.0.
 */
export const R2Catalog = r2CatalogSchema
  .defineOperations({
    // Check first, as enable also succeeds when the catalog exists. The queue
    // makes the check of a second R2Catalog for the bucket see the first one's
    // catalog.
    create: async (params) => {
      await inBucketQueue(params, async () => {
        if (await getCatalog(params)) {
          throw new Error(
            `The bucket name ${params.BucketName} in the Cloudflare account ${params.AccountId} already has a catalog. If you changed the id of the bucket's R2Catalog, change it back. If the catalog was enabled outside notation, remove the R2Catalog resource, or delete the catalog and deploy again. Cloudflare keeps the catalog of a deleted bucket, so it can also be left from an earlier bucket with this name.`,
          );
        }
        await enable(params, params.Token, mapToStandardCreateError);
      });
    },

    // The catalog's jurisdiction isn't compared with the key's, because a
    // difference would make deploy replace the catalog.
    read: async (key, _context, params) => {
      const catalog = await getCatalog(key);
      if (!catalog) {
        throw new ResourceNotFoundError("The R2 bucket has no catalog");
      }
      return {
        ...key,
        Status: catalog.status,
        CatalogName: catalog.name,
        CatalogUri: catalog.catalog_uri,
        // Cloudflare never returns the token, only whether it has one. `null`
        // makes deploy send the token again, such as after the catalog was
        // deleted and enabled again outside notation.
        ...(params?.Token && {
          Token: catalog.credential_status === "present" ? params.Token : null,
        }),
      };
    },

    // The patch has the token only when its version changed or Cloudflare has
    // none. Enable without a token keeps the stored one.
    update: async (key, patch) => {
      await enable(key, patch.Token, mapToStandardError);
    },

    // Without `force`, Cloudflare refuses to delete a catalog that has
    // namespaces, whose tables would otherwise be lost.
    delete: async (key) => {
      try {
        await r2.deleteCatalog(catalogRequest(key));
      } catch (error) {
        const known = matchError(error, r2.deleteCatalog);
        if (known?.kind === "not found") return;
        if (known?.code === "10409") {
          throw new Error(
            `The catalog of the bucket ${key.BucketName} in the Cloudflare account ${key.AccountId} still has namespaces or tables, and deploy deletes only an empty catalog. Drop its tables and namespaces with an Iceberg client, then try again.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (previous, desired, context) =>
      previous.Token && desired && !desired.Token && !context.replace
        ? `Cloudflare can't remove the API token from the catalog of the bucket ${desired.BucketName}. Set Token back, or set it to another token. To stop the maintenance of the catalog's tables, turn off compaction and snapshot expiration in the catalog's settings in Cloudflare.`
        : undefined,
  })
  .requireDependencies<R2CatalogDependencies>()
  .deriveParams(async ({ id, config, deps }) => {
    // Read from the config, as plan doesn't know the output of a new bucket.
    // The checks then fail before deploy creates the bucket.
    const { Jurisdiction } = deps.bucket.config;
    if (!v.is(jurisdictionSchema, Jurisdiction)) {
      throw new Error(
        `${deps.bucket.id} is in the ${Jurisdiction} jurisdiction, and Cloudflare allows a catalog only for a bucket in the default or fedramp jurisdiction. Remove the R2Catalog resource.`,
      );
    }
    if (Jurisdiction === "fedramp" && !hasToken(config)) {
      throw new Error(
        `${deps.bucket.id} is in the fedramp jurisdiction, and Cloudflare enables a catalog there only with an API token. Set Token in the config of ${id}.`,
      );
    }
    return {
      AccountId: deps.bucket.outputRef("AccountId"),
      BucketName: deps.bucket.outputRef("BucketName"),
      Jurisdiction: deps.bucket.outputRef(
        "Jurisdiction",
      ) as OutputRef<CatalogJurisdiction>,
      Status: "active" as const,
    };
  });

export type R2CatalogInstance = InstanceType<typeof R2Catalog>;
