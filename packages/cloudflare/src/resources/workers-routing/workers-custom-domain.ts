// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetCustomDomainOutput } from "@notation/blueprints-cloudflare/workers-routing";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { workersRouting } from "src/api/workers-routing";
import { WorkerScript } from "../workers";

export type WorkersCustomDomainKey = {
  AccountId: string;
  CustomDomainId: string;
};

export type WorkersCustomDomainUpdateParams = {
  Script: string;
  Enabled?: boolean;
  PreviewsEnabled?: boolean;
};

export type WorkersCustomDomainCreateParams =
  WorkersCustomDomainUpdateParams & {
    AccountId: string;
    Hostname: string;
  };

export type WorkersCustomDomainSchema = {
  Key: WorkersCustomDomainKey;
  CreateParams: WorkersCustomDomainCreateParams;
  UpdateParams: WorkersCustomDomainUpdateParams;
  ReadResult: { ZoneId?: string; ZoneName?: string; CertId?: string };
};

const workersCustomDomain = resource<WorkersCustomDomainSchema>({
  type: "cloudflare/workers-routing/WorkersCustomDomain",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Cloudflare deletes a Worker's custom domains with the Worker.
  blocksDeleteOf: [WorkerScript.type],
  // Only a new Hostname forces a replace, and the ID depends on the host name,
  // so both domains can exist at once.
  replaceCreatesFirst: true,
});

const workersCustomDomainSchema = workersCustomDomain.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A custom domain can't move to another account. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  CustomDomainId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The host name that the Worker serves, such as `shop.example.com`. It is the
   * name of a zone of the account, or a name below it.
   */
  Hostname: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/,
        "A custom domain must be a lowercase host name such as shop.example.com, without a scheme, a path, a wildcard or a trailing dot.",
      ),
    ),
  },
  /** The name of the Worker, such as the `scriptName` of a `$worker`. */
  Script: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /**
   * Whether requests to the host name reach the Worker. Cloudflare refuses
   * `false` unless `PreviewsEnabled` is `true`.
   */
  Enabled: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  /**
   * Whether requests to names below the host name reach the previews of the
   * Worker.
   */
  PreviewsEnabled: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /** The ID of the zone that has the host name. */
  ZoneId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /** The name of the zone that has the host name. */
  ZoneName: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /** The ID of the certificate that Cloudflare issued for the host name. */
  CertId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

const keyRequest = (key: WorkersCustomDomainKey) => ({
  account_id: key.AccountId,
  domain_id: key.CustomDomainId,
});

// The PUT resets a flag that the request leaves out. Cloudflare finds the zone
// from the host name.
const putRequest = (params: WorkersCustomDomainCreateParams) => ({
  account_id: params.AccountId,
  hostname: params.Hostname,
  service: params.Script,
  enabled: params.Enabled ?? true,
  previews_enabled: params.PreviewsEnabled ?? false,
});

const takenMessage = (hostname: string, script?: string) =>
  `The host name ${hostname} is already a custom domain${script ? ` of the Worker ${script}` : ""}. Deploy doesn't take it over, because that could take live traffic from the Worker. If you changed the resource ID of this custom domain in your code, change it back. Otherwise, remove the custom domain in Cloudflare and deploy again. An earlier deploy that stopped partway may have made it.`;

/**
 * Throws when the host name is already attached. The PUT that attaches it also
 * changes an existing custom domain of the same Worker, and returns its ID.
 */
async function checkHostnameIsFree(
  params: WorkersCustomDomainCreateParams,
): Promise<void> {
  let found;
  try {
    const { result } = await workersRouting.listCustomDomains({
      account_id: params.AccountId,
      hostname: params.Hostname,
    });
    found = result.find(({ hostname }) => hostname === params.Hostname);
  } catch (error) {
    throw mapToStandardError(error);
  }
  if (found) throw new Error(takenMessage(params.Hostname, found.service));
}

/** Returns the custom domain, or `undefined` when it doesn't exist. */
async function getDomain(
  key: WorkersCustomDomainKey,
): Promise<GetCustomDomainOutput | undefined> {
  try {
    return await workersRouting.getCustomDomain(keyRequest(key));
  } catch (error) {
    const known = matchError(error, workersRouting.getCustomDomain);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

/**
 * A host name whose requests a Worker serves. Cloudflare manages its DNS record
 * and its certificate. Create fails when the host name is already a custom
 * domain or has another DNS record, so deploy never points the traffic of a
 * custom domain that it didn't create at another Worker.
 *
 * Cloudflare serves the host name some time after the create, and gives no sign
 * when it does.
 *
 * Follows the blueprint `cloudflare/workers-routing/custom-domain` at version
 * 1.2.0.
 */
export const WorkersCustomDomain = workersCustomDomainSchema.defineOperations({
  publicUrls: ({ params }) =>
    params.Enabled === false ? [] : [`https://${params.Hostname}`],

  // There is no `find`, because deploy takes over whatever it returns. When the
  // outcome of a create is unknown, the next deploy fails here if Cloudflare
  // made the custom domain.
  create: async (params) => {
    await checkHostnameIsFree(params);
    try {
      const { id } = await workersRouting.putCustomDomain(putRequest(params));
      return { CustomDomainId: id };
    } catch (error) {
      // These are plain errors, because deploy takes over an existing resource
      // after a ResourceAlreadyExistsError.
      const known = matchError(error, workersRouting.putCustomDomain);
      if (known?.code === "100116") {
        throw new Error(takenMessage(params.Hostname), { cause: error });
      }
      if (known?.code === "100117") {
        throw new Error(
          `The zone already has a DNS record for ${params.Hostname}. Delete that record, then deploy again. Cloudflare adds its own record for a custom domain.`,
          { cause: error },
        );
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  read: async (key) => {
    const domain = await getDomain(key);
    if (!domain) {
      throw new ResourceNotFoundError("Workers custom domain was not found");
    }
    return {
      ...key,
      Script: domain.service,
      Enabled: domain.enabled,
      PreviewsEnabled: domain.previews_enabled,
      ZoneId: domain.zone_id,
      ZoneName: domain.zone_name,
      CertId: domain.cert_id,
    };
  },

  // Without the override, Cloudflare refuses to move the host name to another
  // Worker.
  update: async (_key, _patch, params) => {
    try {
      await workersRouting.putCustomDomain({
        ...putRequest(params),
        override_existing_origin: true,
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  // A host name that is attached again has the same ID, so the ID can belong to
  // a custom domain that replaced this one. A custom domain that someone moved
  // to another Worker serves that Worker's traffic, so it stays.
  delete: async (key, state) => {
    const domain = await getDomain(key);
    if (!domain || domain.service !== state.Script) return;
    try {
      await workersRouting.deleteCustomDomain(keyRequest(key));
    } catch (error) {
      const known = matchError(error, workersRouting.deleteCustomDomain);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

export type WorkersCustomDomainInstance = InstanceType<
  typeof WorkersCustomDomain
>;
