import { randomUUID } from "node:crypto";
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type { ListFirewallRulesOutput } from "@notation/blueprints-aws-route53resolver";
import {
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { route53ResolverClient } from "./client";

// What the resources of Route 53 Resolver have in common.

export type Context = ResourceOperationContext | undefined;

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const id = v.pipe(v.string(), v.minLength(1), v.maxLength(64));

export const nameValue = v.pipe(
  v.string(),
  v.regex(
    /^(?!\d+$)[a-zA-Z0-9\-_' ]{1,64}$/,
    "Expected 1 to 64 letters, digits, spaces and - _ ', and not only digits",
  ),
);

export const resolverTags = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.regex(
        /^(?!aws:).{1,128}$/i,
        "Expected a tag key of 1 to 128 characters that doesn't start with aws:",
      ),
    ),
    v.pipe(v.string(), v.regex(/^.{0,256}$/, "Expected up to 256 characters")),
  ),
  v.maxEntries(200, "Expected at most 200 tags"),
);

export const readTags = (name: string, ResourceArn: string): Promise<Tags> =>
  readOrMissing(name, () =>
    allTags(async (NextToken) => {
      const page = await route53ResolverClient().listTagsForResource({
        ResourceArn,
        NextToken,
      });
      return {
        tags: tagsOfList(page.Tags, "Key", "Value"),
        next: page.NextToken,
      };
    }),
  );

/** Makes the tags of a resource equal to `wanted`. */
export async function writeTags(
  name: string,
  ResourceArn: string,
  wanted: Tags = {},
): Promise<void> {
  const resolver = route53ResolverClient();
  const live = await readTags(name, ResourceArn);
  await change(() =>
    replaceTags(live, wanted, {
      untag: (TagKeys) => resolver.untagResource({ ResourceArn, TagKeys }),
      tag: (tags) =>
        resolver.tagResource({
          ResourceArn,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}

/** Returns the entries of every page of a list. Throws if a page comes again. */
export async function allEntries<T>(
  page: (
    token: string | undefined,
  ) => Promise<{ entries: T[] | undefined; next: string | undefined }>,
): Promise<T[]> {
  const entries: T[] = [];
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    const result = await page(token);
    entries.push(...(result.entries ?? []));
    token = result.next || undefined;
    if (token && tokens.has(token)) {
      throw new Error("Route 53 Resolver returned the same page again");
    }
    if (token) tokens.add(token);
  } while (token);
  return entries;
}

export type LiveRule = ListFirewallRulesOutput["FirewallRules"][number];

/** Returns the rules of a group. Throws the error for a missing group. */
export const listRules = (FirewallRuleGroupId: string): Promise<LiveRule[]> =>
  readOrMissing(`The firewall rule group ${FirewallRuleGroupId}`, () =>
    allEntries(async (NextToken) => {
      const page = await route53ResolverClient().listFirewallRules({
        FirewallRuleGroupId,
        NextToken,
      });
      return { entries: page.FirewallRules, next: page.NextToken };
    }),
  );

/** How often a create without an answer tries again, in about a minute. */
const CREATE_ATTEMPTS = 5;

/** Whether an earlier attempt of this create might have made the resource. */
export const mayExist = (context: Context) =>
  typeof context?.token === "string";

/**
 * Makes a resource with a new token, so that AWS never answers with one that
 * someone else made. If no answer arrives, the next attempt looks for a
 * resource with the token, and sends the same token again if there is none.
 */
export async function createOnce<T>(
  what: string,
  context: Context,
  calls: {
    find: (token: string) => Promise<T | undefined>;
    send: (token: string) => Promise<T | undefined>;
  },
): Promise<T> {
  const repeated = mayExist(context);
  const token = repeated ? (context!.token as string) : randomUUID();
  try {
    const made =
      (repeated ? await calls.find(token) : undefined) ??
      (await calls.send(token));
    if (made) return made;
  } catch (error) {
    const known = matchError(error);
    const unanswered = awsCallMayHaveTakenEffect(error);
    if (!repeated && !unanswered) {
      throw mapToStandardCreateError(error, { known });
    }
    const again =
      unanswered ||
      known?.kind === "retry" ||
      // The list can lack a resource that an earlier attempt has just made.
      known?.code === "ResourceExistsException";
    if (again && Number(context?.waits ?? 0) < CREATE_ATTEMPTS) {
      throw waiting(`the answer of AWS to the create of ${what}`, context, {
        token,
      });
    }
    throw new ResourceCreationUnknownError(
      `AWS didn't say whether it created ${what}: ${messageOf(error)} Look for it in Route 53 Resolver before you deploy again. Its CreatorRequestId is ${token}.`,
      { cause: error },
    );
  }
  throw new ResourceCreationUnknownError(
    `The create of ${what} returned no ID. Look for it in Route 53 Resolver before you deploy again. Its CreatorRequestId is ${token}.`,
  );
}

/**
 * Makes the calls of an update one after another, and waits for the resource
 * after each. The context keeps the steps that are left, so that an attempt
 * doesn't repeat a step because a read still shows the old value. Only a step
 * in `notTwice` that got no answer makes the next attempt plan again.
 */
export const inSteps = <Step extends object>(
  what: string,
  context: Context,
  calls: {
    /** Waits until AWS has finished the last step, or throws if it failed. */
    settle: (left: Step[] | undefined) => Promise<void>;
    /** Gets the steps that were left if the first of them got no answer. */
    plan: (left?: Step[]) => Promise<Step[]>;
    send: (step: Step) => Promise<unknown>;
    /** Whether the step would do harm, or fail, if AWS has already done it. */
    notTwice?: (step: Step) => boolean;
  },
): Promise<void> =>
  keepContext(context, async () => {
    const left = context?.steps as Step[] | undefined;
    await calls.settle(left);
    const planned = left && !context?.unanswered;
    const [step, ...rest] = planned ? left : await calls.plan(left);
    if (!step) {
      if (left?.length) await calls.settle([]);
      return;
    }
    try {
      await calls.send(step);
    } catch (error) {
      const unanswered =
        ResourceOperationPendingError.is(error) &&
        awsCallMayHaveTakenEffect(error.cause);
      if (!unanswered || !calls.notTwice?.(step)) throw error;
      const steps = [step, ...rest];
      return keepContext(
        { ...context, steps, unanswered } as ResourceOperationContext,
        () => Promise.reject(error),
      );
    }
    throw waiting(`AWS to change ${what}`, { ...context, waits: 0 }, {
      steps: rest,
      unanswered: false,
    } as ResourceOperationContext);
  });

/** Deletes a resource, and waits until AWS doesn't return it any more. */
export const deleteAndWait = <Live extends { Status?: string }>(
  what: string,
  context: Context,
  calls: {
    read: () => Promise<Live>;
    /** The states in which AWS refuses a delete for a while. */
    changing: string[];
    /** Throws if the resource must not be deleted. */
    check?: (live: Live) => void | Promise<void>;
    remove: (live: Live) => Promise<unknown>;
    /** What to do when AWS refuses the delete. */
    advice: string;
  },
): Promise<void> =>
  keepContext(context, async () => {
    const live = await orMissing(calls.read());
    if (!live) return;
    if (!context?.deleting && live.Status !== "DELETING") {
      if (live.Status && calls.changing.includes(live.Status)) {
        throw waiting(`${what}, which is ${live.Status}`, context);
      }
      await calls.check?.(live);
      try {
        await calls.remove(live);
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "not found") return;
        if (known?.kind !== "refused" && known?.kind !== "invalid input") {
          throw mapToStandardError(error, { known });
        }
        throw new ResourceDeletionRefusedError(
          `Route 53 Resolver refused to delete ${what}: ${messageOf(error)} ${calls.advice}`,
          { cause: error },
        );
      }
    }
    throw waiting(`AWS to delete ${what}`, context, { deleting: true });
  });
