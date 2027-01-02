// Checking level: untested
import * as v from "valibot";
import { resource, type ResourceOperationContext } from "@notation/resource";
import type { GetDomainNameOutput } from "@notation/blueprints-aws-api-gateway";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagMap, tagsOfMap } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  arnPart,
  create,
  fieldOperations,
  fixedNames,
  isOther,
  listOperations,
  memberOperations,
  observe,
  optionalText,
  PROVIDER,
  readLive,
  refuseExisting,
  refuseRemoval,
  remove,
  sendPatch,
  setTags,
  tags,
  type Field,
  type Operation,
} from "./shared";

const values = (
  await optionalPackage(
    "api-gateway",
    () => import("@notation/blueprints-aws-api-gateway/domain-name"),
    "api-gateway-rest",
  )
).values;

const NAME = "APIGatewayDomainName";

const output = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;

const items = {
  /** The domain in lower case, such as `api.example.com`. */
  DomainName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(\*\.)?([a-z0-9-]+\.)+[a-z0-9-]+$/,
        "Expected a domain in lower case, such as api.example.com",
      ),
    ),
  },
  /** The ACM certificate of an `EDGE` domain, from `us-east-1`. */
  CertificateArn: optionalText,
  /** The ACM certificate of a `REGIONAL` domain, from the region of the API. */
  RegionalCertificateArn: optionalText,
  /**
   * A public ACM certificate that proves that you own the domain. Mutual TLS
   * needs it if the certificate of the domain is imported or private.
   */
  OwnershipVerificationCertificateArn: optionalText,
  EndpointConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      /** Both types at once are for a move from one to the other. */
      types: v.pipe(
        v.array(v.picklist(["REGIONAL", "EDGE"])),
        v.minLength(1),
        v.maxLength(2),
      ),
      ipAddressType: v.optional(
        v.picklist(values["endpointConfiguration.ipAddressType"]),
      ),
    }),
  },
  /** The TLS versions and ciphers that the domain accepts. */
  SecurityPolicy: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.securityPolicy),
  },
  EndpointAccessMode: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.endpointAccessMode),
  },
  /** Asks each caller for a certificate that the truststore knows. */
  MutualTlsAuthentication: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      /** The object with the certificates, such as `s3://bucket/key.pem`. */
      truststoreUri: v.pipe(v.string(), v.startsWith("s3://")),
      truststoreVersion: v.optional(v.string()),
    }),
  },
  /** Whether routing rules or base path mappings choose the API. */
  RoutingMode: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.routingMode),
  },
  Tags: tags,
  /** What the DNS record of a `REGIONAL` domain has to point to. */
  RegionalDomainName: output,
  RegionalHostedZoneId: output,
  /** What the DNS record of an `EDGE` domain has to point to. */
  DistributionDomainName: output,
  DistributionHostedZoneId: output,
  DomainNameId: output,
  /** `PENDING_…` means that AWS waits for you to do something. */
  DomainNameStatus: output,
} as const;

const FIELDS: Record<string, Field> = {
  OwnershipVerificationCertificateArn: {
    path: "/ownershipVerificationCertificateArn",
    removable: true,
  },
  SecurityPolicy: { path: "/securityPolicy", hasDefault: true },
  EndpointAccessMode: { path: "/endpointAccessMode", hasDefault: true },
  RoutingMode: { path: "/routingMode", hasDefault: true },
};
const CERTIFICATES: Record<string, Field> = {
  CertificateArn: { path: "/certificateArn", removable: true },
  RegionalCertificateArn: { path: "/regionalCertificateArn", removable: true },
};

/**
 * Untested. Replacement is disabled. A domain of your own for your APIs. It is
 * only for public domains. It makes no DNS record. Deploy reads the domain
 * before it creates it, and refuses one that exists.
 *
 * Follows the blueprint `aws/api-gateway/domain-name` at version 1.0.0.
 */
export const APIGatewayDomainName = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayDomainName",
  provider: PROVIDER,
  deletes: "host name, which your DNS records point to",
  requireCreateResult: true,
  untested: true,
})
  .defineSchema(items)
  .defineOperations({
    create: async (params) => {
      const client = apiGatewayClient();
      await refuseExisting(NAME, () => client.getDomainName(request(params)));
      await create(() =>
        client.createDomainName({
          ...request(params),
          certificateArn: params.CertificateArn,
          regionalCertificateArn: params.RegionalCertificateArn,
          ownershipVerificationCertificateArn:
            params.OwnershipVerificationCertificateArn,
          endpointConfiguration: params.EndpointConfiguration,
          securityPolicy: params.SecurityPolicy,
          endpointAccessMode: params.EndpointAccessMode,
          mutualTlsAuthentication: params.MutualTlsAuthentication,
          routingMode: params.RoutingMode,
          tags: tagMap(params.Tags),
        }),
      );
    },

    read: async (key, context, params) => {
      const live = await readDomain(key);
      checkDomain(key, live, context);
      return {
        ...key,
        ...observe(params, settingsOf(live)),
        Tags: tagsOfMap(live.tags),
        RegionalDomainName: live.regionalDomainName,
        RegionalHostedZoneId: live.regionalHostedZoneId,
        DistributionDomainName: live.distributionDomainName,
        DistributionHostedZoneId: live.distributionHostedZoneId,
        DomainNameId: live.domainNameId,
        DomainNameStatus: live.domainNameStatus,
      };
    },

    update: (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const live = await readDomain(key);
        checkDomain(key, live, context);
        const settings = settingsOf(live);
        const endpoint = params.EndpointConfiguration;
        const types = live.endpointConfiguration?.types;
        if (endpoint && losesTypes(types, endpoint.types)) {
          throw new Error(TYPE_CHANGE);
        }

        const migration = [
          ...fieldOperations(CERTIFICATES, patch, params, settings),
          ...("EndpointConfiguration" in patch && endpoint
            ? listOperations(
                "/endpointConfiguration/types",
                endpoint.types,
                types,
              )
            : []),
        ];
        const operations = [
          ...migration.filter(({ op }) => op !== "remove"),
          ...fieldOperations(FIELDS, patch, params, settings),
          ...("EndpointConfiguration" in patch
            ? memberOperations(
                "/endpointConfiguration",
                { ipAddressType: endpoint?.ipAddressType },
                live.endpointConfiguration,
                { add: "replace" },
              )
            : []),
          ...("MutualTlsAuthentication" in patch
            ? truststoreOperations(
                params.MutualTlsAuthentication,
                live.mutualTlsAuthentication,
              )
            : []),
        ];
        // AWS takes what the move removes only in a request of its own, once
        // the domain is ready again. The next attempt finds the rest to do.
        const removals = migration.filter(({ op }) => op === "remove");
        await change(key, operations.length > 0 ? operations : removals);
        if (operations.length > 0 && removals.length > 0) {
          throw waiting(`the domain ${key.DomainName} to change`, context);
        }
        if ("Tags" in patch) {
          const name = arnPart("DomainName", key.DomainName);
          await setTags(`/domainnames/${name}`, live.tags, params.Tags);
        }
      }),

    delete: (key) =>
      remove(() => apiGatewayClient().deleteDomainName(request(key))),

    rejectChange: (previous, desired) => {
      const before = previous.EndpointConfiguration?.types;
      const after = desired?.EndpointConfiguration?.types;
      if (after && isOther(before, after) && losesTypes(before, after)) {
        return TYPE_CHANGE;
      }
      return refuseRemoval(previous, desired, [
        ...fixedNames(FIELDS),
        "EndpointConfiguration",
      ]);
    },
  });

export type APIGatewayDomainNameInstance = InstanceType<
  typeof APIGatewayDomainName
>;

type Key = { DomainName: string };

const request = ({ DomainName }: Key) => ({ domainName: DomainName });

const readDomain = (key: Key) =>
  readLive(NAME, () => apiGatewayClient().getDomainName(request(key)));

const change = (key: Key, operations: Operation[]) =>
  sendPatch(operations, (input) =>
    apiGatewayClient().updateDomainName({ ...request(key), ...input }),
  );

const checkDomain = (
  { DomainName }: Key,
  live: GetDomainNameOutput,
  context: ResourceOperationContext | undefined,
) =>
  checkState(
    `the domain ${DomainName}`,
    live.domainNameStatus,
    { changing: ["UPDATING", "PENDING"], failed: ["FAILED"] },
    context,
  );

const TYPE_CHANGE =
  "This would take away the host name that your DNS records point to. First set EndpointConfiguration.types to both REGIONAL and EDGE, with a certificate for each, and deploy. Then move your DNS records to the new host name, and remove the old type in another deploy.";

/** Whether none of the current types stays. */
const losesTypes = (
  before: readonly string[] | undefined,
  after: readonly string[],
) => !!before?.length && !before.some((type) => after.includes(type));

type Truststore = { truststoreUri?: string; truststoreVersion?: string };

function truststoreOperations(
  wanted: Truststore | undefined,
  live: Truststore | undefined,
): Operation[] {
  const path = "/mutualTlsAuthentication";
  const removed = (["truststoreVersion", "truststoreUri"] as const)
    .filter((name) => live?.[name] && !wanted?.[name])
    .map((name): Operation => ({ op: "remove", path: `${path}/${name}` }));
  return [...memberOperations(path, wanted, live), ...removed];
}

const settingsOf = (live: GetDomainNameOutput) => ({
  CertificateArn: live.certificateArn,
  RegionalCertificateArn: live.regionalCertificateArn,
  OwnershipVerificationCertificateArn: live.ownershipVerificationCertificateArn,
  EndpointConfiguration: live.endpointConfiguration,
  SecurityPolicy: live.securityPolicy,
  EndpointAccessMode: live.endpointAccessMode,
  MutualTlsAuthentication: live.mutualTlsAuthentication,
  RoutingMode: live.routingMode,
});
