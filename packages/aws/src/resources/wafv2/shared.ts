import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  GetRuleGroupOutput,
  GetWebACLOutput,
} from "@notation/blueprints-aws-wafv2";
import {
  containsUnknownAfterApply,
  findCredentialMarkers,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { change, readOrMissing } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { canonical, inFormOf } from "src/resources/utils/live-form";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { wafv2Client } from "./client";
import {
  fromWaf,
  toWafRules,
  type Rule,
  type visibilityConfigValue,
} from "./web-acl-rules";

// What a web ACL and a rule group have in common, and the errors of the
// resources that refer to them.

const values = (
  await optionalPackage(
    "wafv2",
    () => import("@notation/blueprints-aws-wafv2/web-acl"),
  )
).values;

export const wafName = v.pipe(
  v.string(),
  v.regex(
    /^[\w-]{1,128}$/,
    "Expected 1 to 128 letters, digits, hyphens and underscores",
  ),
);

export const descriptionValue = v.pipe(
  v.string(),
  v.regex(
    /^$|^[\w+=:#@/,.-][\w+=:#@/,.\s-]{1,254}[\w+=:#@/,.-]$/,
    "Expected 3 to 256 letters, digits, spaces and _ + = : # @ / , . - that don't start or end with a space",
  ),
);

export const customResponseBodiesValue = v.record(
  wafName,
  v.strictObject({
    ContentType: v.picklist(values["CustomResponseBodies[].ContentType"]),
    Content: v.pipe(v.string(), v.minLength(1), v.maxLength(10_240)),
  }),
);

/** The settings that a web ACL and a rule group both have. */
export type SharedSettings = {
  Rules?: Rule[];
  VisibilityConfig: v.InferOutput<typeof visibilityConfigValue>;
  Description?: string;
  CustomResponseBodies?: v.InferOutput<typeof customResponseBodiesValue>;
};

/** Returns these settings for a request, which replaces all of them. */
export const sharedSettings = (params: SharedSettings) => ({
  Rules: toWafRules(params.Rules),
  VisibilityConfig: params.VisibilityConfig,
  // AWS WAF refuses these when they are empty.
  Description: params.Description || undefined,
  CustomResponseBodies:
    Object.keys(params.CustomResponseBodies ?? {}).length > 0
      ? params.CustomResponseBodies
      : undefined,
});

export function readSharedSettings(
  live: GetWebACLOutput["WebACL"] | GetRuleGroupOutput["RuleGroup"],
  params: Partial<SharedSettings> | undefined,
): SharedSettings {
  const value = (name: keyof SharedSettings, found: unknown) =>
    liveValue(params?.[name], found);
  return {
    Rules: value("Rules", fromWaf(live.Rules)),
    VisibilityConfig: value("VisibilityConfig", live.VisibilityConfig),
    Description: value("Description", live.Description ?? ""),
    CustomResponseBodies: value(
      "CustomResponseBodies",
      live.CustomResponseBodies ?? {},
    ),
  } as SharedSettings;
}

const unordered: ReadonlySet<string> = new Set();

/**
 * Returns a live setting in the form of config. AWS WAF gives every rule and
 * transformation a priority of its own, so the order of a list has no meaning.
 * A member of a rule that only AWS WAF has is a difference, because it can
 * weaken the rule.
 */
export function liveValue(config: unknown, live: unknown): unknown {
  // A credential that got into config must not be read as plain text.
  if (findCredentialMarkers(config).length > 0) return config;
  const found = canonical(live, unordered);
  return config != null && !containsUnknownAfterApply(config)
    ? inFormOf(config, canonical(config, unordered), found, unordered)
    : found;
}

/** Why `refuseCredentials` refuses a credential for `kind`. */
export const credentialReason = (kind: string) =>
  `Everyone who can read the ${kind} would see it. Put the text in a regex pattern set outside Notation, and refer to the set instead.`;

/**
 * The message for a name that is in use. Throw it as a plain error, because
 * deploy takes over a resource that is reported as existing.
 */
export const nameTaken = (kind: string, name: string) =>
  `A ${kind} named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the ${kind}. Check it in AWS WAF. Delete it and deploy again only if it is yours and nothing uses it.`;

/**
 * Makes a delete that AWS WAF refuses while something uses the resource. The
 * same destroy can have removed the last use a moment ago, so this waits for
 * some minutes before it gives up with `refusal`.
 */
export const deleteUnused = (
  { what, refusal }: { what: string; refusal: string },
  context: ResourceOperationContext | undefined,
  call: () => Promise<void>,
): Promise<void> =>
  keepContext(context, async () => {
    try {
      await call();
    } catch (error) {
      if (ResourceNotFoundError.is(error)) return;
      const known = matchError(error);
      if (known?.kind === "not found") return;
      if (known?.code !== "WAFAssociatedItemException") {
        throw mapToStandardError(error, { known });
      }
      const inUse = typeof context?.inUse === "number" ? context.inUse : 0;
      if (inUse < 8) {
        throw waiting(`other resources to release ${what}`, context, {
          inUse: inUse + 1,
        });
      }
      throw new ResourceDeletionRefusedError(refusal, { cause: error });
    }
  });

/**
 * Returns the error that makes deploy try again while AWS WAF can't find a
 * resource that is new, or undefined for another error. AWS says that a new
 * one can take several minutes until others can use it.
 */
export function notReady(
  cause: unknown,
  { what, advice }: { what: string; advice: string },
): ResourceOperationPendingError | undefined {
  const code = matchError(cause)?.code;
  if (
    code !== "WAFNonexistentItemException" &&
    code !== "WAFUnavailableEntityException"
  ) {
    return undefined;
  }
  return new ResourceOperationPendingError(
    `Waiting for AWS WAF to find ${what}`,
    { retryAfterMs: 15_000, cause, advice },
  );
}

/** `name` is the class whose tags these are, for the error if it's missing. */
export const readTags = (name: string, ResourceARN: string): Promise<Tags> =>
  readOrMissing(name, () =>
    allTags(async (NextMarker) => {
      const output = await wafv2Client().listTagsForResource({
        ResourceARN,
        NextMarker,
      });
      return {
        tags: tagsOfList(output.TagInfoForResource?.TagList, "Key", "Value"),
        next: output.NextMarker,
      };
    }),
  );

export async function writeTags(
  name: string,
  ResourceARN: string,
  wanted: Tags,
): Promise<void> {
  const waf = wafv2Client();
  const current = await readTags(name, ResourceARN);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) => waf.untagResource({ ResourceARN, TagKeys }),
      tag: (tags) =>
        waf.tagResource({
          ResourceARN,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}
