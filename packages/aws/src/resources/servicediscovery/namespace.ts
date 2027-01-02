import * as v from "valibot";
import type {
  GetNamespaceOutput,
  UpdatePrivateDnsNamespaceInput,
} from "@notation/blueprints-aws-servicediscovery";
import { isUnknownAfterApply, type SchemaItem } from "@notation/resource";
import { tagsValue } from "src/resources/tags";
import { removedMember } from "src/resources/utils/removed-member";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { cloudMapClient } from "./client";
import {
  change,
  changeWithOperation,
  descriptionValue,
  isStarted,
  read,
  readTags,
  remove,
  setTags,
  ttlValue,
} from "./shared";

export type NamespaceKey = { Id: string };

export type NamespaceUpdateParams = {
  Description?: string;
  Tags?: Record<string, string>;
};

export type DnsNamespaceUpdateParams = NamespaceUpdateParams & {
  /** The time for which resolvers remember that a name doesn't exist. */
  Properties?: { DnsProperties: { SOA: { TTL: number } } };
};

export type NamespaceReadResult = { Arn?: string };

export type DnsNamespaceReadResult = NamespaceReadResult & {
  HostedZoneId?: string;
};

export const namespaceItems = {
  /** The ID that Cloud Map assigns to the namespace. */
  Id: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: descriptionValue,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: tagsValue,
  },
  Arn: { propertyType: "computed", presence: "optional", value: v.string() },
} as const satisfies Record<string, SchemaItem<any>>;

export const dnsNamespaceItems = {
  ...namespaceItems,
  Properties: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      DnsProperties: v.object({
        SOA: v.object({
          /** In seconds. */
          TTL: ttlValue,
        }),
      }),
    }),
  },
  /** The Route 53 hosted zone that Cloud Map creates for the namespace. */
  HostedZoneId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const satisfies Record<string, SchemaItem<any>>;

type Live = GetNamespaceOutput["Namespace"];

const describe = async (name: string, { Id }: NamespaceKey): Promise<Live> => {
  const { Namespace } = await read(name, () =>
    cloudMapClient().getNamespace({ Id }),
  );
  return Namespace;
};

export async function readNamespace(name: string, key: NamespaceKey) {
  const live = await describe(name, key);
  const ttl = live.Properties?.DnsProperties?.SOA?.TTL;
  return {
    namespace: {
      Id: key.Id,
      // Deploy compares only what the read returns, so a description that
      // someone removed has to be an empty text.
      Description: live.Description ?? "",
      Arn: live.Arn,
      Tags: await readTags(live.Arn),
    },
    dns: {
      HostedZoneId: live.Properties?.DnsProperties?.HostedZoneId,
      Properties:
        ttl === undefined
          ? undefined
          : { DnsProperties: { SOA: { TTL: ttl } } },
    },
  };
}

/** Updates the tags of a namespace, before the operation that changes the rest. */
export async function updateNamespaceTags(
  name: string,
  key: NamespaceKey,
  patch: object,
  params: NamespaceUpdateParams,
  context: Parameters<typeof isStarted>[0],
): Promise<void> {
  if (!("Tags" in patch) || isStarted(context)) return;
  const { Arn } = await describe(name, key);
  await setTags(Arn, params.Tags);
}

/** Updates a private or a public DNS namespace with its own `call`. */
export async function updateDnsNamespace(
  name: string,
  key: NamespaceKey,
  patch: object,
  params: DnsNamespaceUpdateParams,
  context: Parameters<typeof isStarted>[0],
  call: (
    input: UpdatePrivateDnsNamespaceInput,
  ) => Promise<{ OperationId?: string }>,
): Promise<void> {
  await updateNamespaceTags(name, key, patch, params, context);
  if (!("Description" in patch) && !("Properties" in patch)) return;
  await changeWithOperation(
    "the update of the namespace",
    context,
    async () => {
      const { namespace, dns } = await readNamespace(name, key);
      // AWS doesn't say what the update does to a setting that it leaves out.
      const unset = unsetSettings(
        patch,
        params,
        { Description: namespace.Description, Properties: dns.Properties },
        ["Description", "Properties"],
      );
      try {
        return await change(() =>
          call({
            Id: key.Id,
            Namespace: {
              ...unset,
              ...("Description" in patch || params.Description !== undefined
                ? { Description: params.Description ?? "" }
                : {}),
              ...(params.Properties && { Properties: params.Properties }),
            },
          }),
        );
      } catch (error) {
        throw explainUnsetSettings(error, unset);
      }
    },
  );
}

/** Deletes a namespace. Cloud Map refuses that while it has services. */
export const deleteNamespace = (
  { Id }: NamespaceKey,
  context: Parameters<typeof isStarted>[0],
): Promise<void> =>
  changeWithOperation("the delete of the namespace", context, () =>
    remove(
      () => cloudMapClient().deleteNamespace({ Id }),
      "Cloud Map deletes a namespace only when it has no services. Delete its services first, also those that Notation didn't create.",
    ),
  );

/** The error for a name that another namespace has. */
export const namespaceTaken = (name: string) =>
  `Cloud Map already has the namespace ${name}, and Notation can't confirm that this deployment created it. An interrupted deploy can have made it. If it is yours and has no services, delete it and deploy again. Otherwise, choose another name.`;

/** Refuses to remove the TTL of a DNS namespace, which deploy can't reset. */
export function rejectTtlRemoval(
  previous: DnsNamespaceUpdateParams,
  desired: DnsNamespaceUpdateParams | undefined,
): string | undefined {
  if (!desired || isUnknownAfterApply(desired)) return undefined;
  const removed = removedMember(
    previous.Properties,
    desired.Properties,
    "Properties",
  );
  return (
    removed &&
    `Deploy can't reset ${removed}. Set the TTL that you want instead of removing it.`
  );
}
