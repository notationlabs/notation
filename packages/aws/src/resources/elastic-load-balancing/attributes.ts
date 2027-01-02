import type {
  DescribeLoadBalancerAttributesOutput,
  ModifyLoadBalancerAttributesInput,
} from "@notation/blueprints-aws-elastic-load-balancing";
import * as v from "valibot";
import { onlyConfigured } from "src/resources/utils/only-configured";
import { removedMember } from "src/resources/utils/removed-member";

type Live = DescribeLoadBalancerAttributesOutput["LoadBalancerAttributes"];
type Sent = ModifyLoadBalancerAttributesInput["LoadBalancerAttributes"];

const seconds = (max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(max));

export const attributesValue = v.object({
  /** Whether each node sends traffic to the instances of every zone. */
  CrossZoneLoadBalancing: v.optional(v.object({ Enabled: v.boolean() })),
  /** The access logs, which AWS writes to an S3 bucket. */
  AccessLog: v.optional(
    v.object({
      Enabled: v.boolean(),
      S3BucketName: v.optional(v.string()),
      /** The minutes between two log files, 5 or 60. */
      EmitInterval: v.optional(v.picklist([5, 60])),
      S3BucketPrefix: v.optional(v.string()),
    }),
  ),
  /** How long an instance that leaves can finish its requests. */
  ConnectionDraining: v.optional(
    v.object({
      Enabled: v.boolean(),
      /** In seconds. */
      Timeout: v.optional(seconds(3600)),
    }),
  ),
  ConnectionSettings: v.optional(
    v.object({
      /** The seconds after which AWS closes an idle connection. */
      IdleTimeout: seconds(3600),
    }),
  ),
  /** Such as `elb.http.desyncmitigationmode`. */
  AdditionalAttributes: v.optional(
    v.pipe(
      v.array(v.object({ Key: v.string(), Value: v.string() })),
      v.maxLength(10),
      v.check(
        (list) => new Set(list.map(({ Key }) => Key)).size === list.length,
        "Expected each Key once",
      ),
    ),
  ),
});

export type LoadBalancerAttributes = v.InferOutput<typeof attributesValue>;

/** Returns the live values of the attributes that the config sets. */
export function observedAttributes(
  live: Live,
  wanted: LoadBalancerAttributes,
): LoadBalancerAttributes {
  const { AdditionalAttributes, ...groups } = live;
  return {
    ...(onlyConfigured(groups, wanted) as LoadBalancerAttributes),
    ...(wanted.AdditionalAttributes && {
      AdditionalAttributes: wanted.AdditionalAttributes.flatMap(({ Key }) => {
        const found = AdditionalAttributes?.find((entry) => entry.Key === Key);
        return found ? [{ Key, Value: found.Value }] : [];
      }),
    }),
  };
}

/**
 * Returns the request that sets the attributes of the config, and the live ones
 * that it sends back. AWS doesn't say what an update does to an attribute that
 * the request leaves out.
 */
export function attributesToSend(
  live: Live,
  wanted: LoadBalancerAttributes,
): { request: Sent; sentBack: object } {
  const sentBack: Record<string, unknown> = {};
  /** The live members of a group that the config leaves out. */
  const unset = <T extends object>(
    name: string,
    group: T | undefined,
    set: object | undefined,
  ): Partial<T> => {
    const kept = Object.fromEntries(
      Object.entries(group ?? {}).filter(
        ([member, value]) =>
          (set as Record<string, unknown> | undefined)?.[member] ===
            undefined &&
          value !== undefined &&
          value !== "",
      ),
    ) as Partial<T>;
    if (Object.keys(kept).length > 0) sentBack[name] = kept;
    return kept;
  };
  const others = (live.AdditionalAttributes ?? []).filter(
    ({ Key }) =>
      !wanted.AdditionalAttributes?.some((entry) => entry.Key === Key),
  );
  if (others.length > 0) sentBack.AdditionalAttributes = others;
  const additional = [...(wanted.AdditionalAttributes ?? []), ...others];

  const group = <
    K extends Exclude<keyof Live & keyof Sent, "AdditionalAttributes">,
  >(
    name: K,
  ) => {
    const value = {
      ...unset(name, live[name], wanted[name]),
      ...withoutUndefined(wanted[name]),
    };
    return Object.keys(value).length > 0
      ? { [name]: value as NonNullable<Sent[K]> }
      : {};
  };
  return {
    request: {
      ...group("CrossZoneLoadBalancing"),
      ...group("AccessLog"),
      ...group("ConnectionDraining"),
      ...group("ConnectionSettings"),
      ...(additional.length > 0 && { AdditionalAttributes: additional }),
    },
    sentBack,
  };
}

const withoutUndefined = (group: object | undefined) =>
  Object.fromEntries(
    Object.entries(group ?? {}).filter(([, value]) => value !== undefined),
  );

/** Refuses to stop managing an attribute, because AWS would keep its value. */
export function rejectAttributeRemoval(
  previous: LoadBalancerAttributes | undefined,
  desired: LoadBalancerAttributes | undefined,
): string | undefined {
  const keys = (attributes: LoadBalancerAttributes | undefined) =>
    Object.fromEntries(
      // A value that isn't known yet has no list to go through.
      (Array.isArray(attributes?.AdditionalAttributes)
        ? attributes.AdditionalAttributes
        : []
      ).map(({ Key }) => [Key, true]),
    );
  const removed =
    removedMember(previous, desired, "LoadBalancerAttributes") ??
    (Array.isArray(desired?.AdditionalAttributes)
      ? removedMember(
          keys(previous),
          keys(desired),
          "LoadBalancerAttributes.AdditionalAttributes",
        )
      : undefined);
  return (
    removed &&
    `Deploy can't reset ${removed}. Set the value that you want instead of removing it.`
  );
}
