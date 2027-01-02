// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type { UpdateFirewallDomainsInput } from "@notation/blueprints-aws-route53resolver";
import { resource } from "@notation/resource";
import { readOrMissing } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { tagList, type Tags } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { route53ResolverClient } from "./client";
import {
  allEntries,
  createOnce,
  deleteAndWait,
  nameValue,
  readTags,
  resolverTags,
  writeTags,
  type Context,
} from "./shared";

const NAME = "Route53ResolverFirewallDomainList";

/** How many domains UpdateFirewallDomains takes. */
const BATCH = 1_000;

export type Route53ResolverFirewallDomainListKey = { Id: string };
export type Route53ResolverFirewallDomainListUpdateParams = {
  Domains?: string[];
  Tags?: Tags;
};
export type Route53ResolverFirewallDomainListCreateParams = {
  Name: string;
} & Route53ResolverFirewallDomainListUpdateParams;
export type Route53ResolverFirewallDomainListSchema = {
  Key: Route53ResolverFirewallDomainListKey;
  CreateParams: Route53ResolverFirewallDomainListCreateParams;
  UpdateParams: Route53ResolverFirewallDomainListUpdateParams;
  ReadResult: { Arn: string };
};

/** One name for a domain, however it is written. */
const canonical = (domain: string) => domain.toLowerCase().replace(/\.$/, "");

const domains = v.pipe(
  v.array(
    v.pipe(
      v.string(),
      v.regex(
        /^[^\s,;"'/\\]{1,255}$/,
        "Expected a domain of up to 255 characters, such as example.com or *.example.com",
      ),
    ),
  ),
  v.check(
    (list) => new Set(list.map(canonical)).size === list.length,
    "Expected each domain once",
  ),
);

/**
 * Untested. Replacement is disabled. A list of domains for DNS Firewall rules.
 * Each create makes a new list, also if another one has the same name. An
 * update adds the new domains before it removes the old ones. Without `Domains`,
 * deploy neither reads nor changes the domains.
 *
 * Follows the blueprint `aws/route53resolver/firewall-domain-list` at version 1.0.0.
 */
export const Route53ResolverFirewallDomainList =
  resource<Route53ResolverFirewallDomainListSchema>({
    type: "aws/route53resolver/Route53ResolverFirewallDomainList",
    provider: "@notation/aws/resources/route53resolver",
    // Without Domains, something else has filled the list.
    deletes: (params) =>
      params?.Domains === undefined
        ? "domains that your code doesn't have"
        : false,
    untested: true,
  })
    .defineSchema({
      Name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: nameValue,
      },
      /**
       * The domains, such as `example.com`, or `*.example.com` for all of its
       * subdomains. Leave it out to fill the list outside deploy.
       */
      Domains: {
        propertyType: "param",
        presence: "optional",
        value: domains,
      },
      Tags: {
        propertyType: "param",
        presence: "optional",
        value: resolverTags,
        default: {},
      },
      /** The ID, which starts with `rslvr-fdl-`. */
      Id: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      Arn: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async ({ Name, Domains, Tags }, context) => {
        const Id =
          createdKey(context) ??
          (
            await createOnce<{ Id: string }>(
              `the domain list ${Name}`,
              context,
              {
                find: findByToken,
                send: async (CreatorRequestId) =>
                  (
                    await route53ResolverClient().createFirewallDomainList({
                      CreatorRequestId,
                      Name,
                      Tags: tagList(Tags, "Key", "Value"),
                    })
                  ).FirewallDomainList,
              },
            )
          ).Id;
        if (Domains?.length) {
          await finishLongCreate(NAME, Id, context, (current) =>
            setDomains(Id, Domains, current),
          );
        }
        return { Id };
      },

      // The name can't change, so a read leaves it out.
      read: async ({ Id }, context, params) => {
        checkCreated(NAME, Id);
        const { Arn } = await settled(Id, context);
        return {
          Id,
          Arn,
          ...(params?.Domains !== undefined && {
            Domains: inFormOf(params.Domains, await listDomains(Id)),
          }),
          Tags: await readTags(NAME, Arn),
        };
      },

      update: ({ Id }, patch, { Domains, Tags }, _state, context) =>
        keepContext(context, async () => {
          if ("Domains" in patch && Domains !== undefined) {
            await setDomains(Id, Domains, context);
          }
          if ("Tags" in patch) {
            const { Arn } = await settled(Id, context);
            await writeTags(NAME, Arn, Tags);
          }
        }),

      delete: ({ Id }, _state, context) =>
        deleteAndWait(nameOf(Id), context, {
          read: () => getList(Id),
          changing: ["IMPORTING", "UPDATING"],
          remove: () =>
            route53ResolverClient().deleteFirewallDomainList({
              FirewallDomainListId: Id,
            }),
          advice: "Delete the rules that use it, then try again.",
        }),
    });

export type Route53ResolverFirewallDomainListInstance = InstanceType<
  typeof Route53ResolverFirewallDomainList
>;

const nameOf = (Id: string) => `the firewall domain list ${Id}`;

const getList = async (FirewallDomainListId: string) =>
  (
    await readOrMissing(NAME, () =>
      route53ResolverClient().getFirewallDomainList({ FirewallDomainListId }),
    )
  ).FirewallDomainList;

/** Waits until AWS has finished a change. A failed import changes nothing here. */
async function settled(Id: string, context: Context) {
  const live = await getList(Id);
  checkState(
    nameOf(Id),
    live.Status,
    { changing: ["IMPORTING", "UPDATING", "DELETING"], failed: [] },
    context,
  );
  return live;
}

const listDomains = (FirewallDomainListId: string) =>
  readOrMissing(NAME, () =>
    allEntries(async (NextToken) => {
      const page = await route53ResolverClient().listFirewallDomains({
        FirewallDomainListId,
        NextToken,
      });
      return { entries: page.Domains, next: page.NextToken };
    }),
  );

/** Returns the live domains as config writes them, and in its order. */
function inFormOf(wanted: string[], live: string[]): string[] {
  const names = new Set(live.map(canonical));
  const known = new Set(wanted.map(canonical));
  return [
    ...wanted.filter((domain) => names.has(canonical(domain))),
    ...live.filter((domain) => !known.has(canonical(domain))).sort(),
  ];
}

/**
 * Makes the domains equal to `wanted`, with a call for each batch. An attempt
 * that follows a wait compares the lists again, unless the last batch was sent.
 */
async function setDomains(
  FirewallDomainListId: string,
  wanted: string[],
  context: Context,
): Promise<void> {
  await settled(FirewallDomainListId, context);
  if (context?.sentDomains) return;
  const live = await listDomains(FirewallDomainListId);
  const without = (list: string[], other: string[]) => {
    const names = new Set(other.map(canonical));
    return list.filter((domain) => !names.has(canonical(domain)));
  };
  const batches = [
    ...batchesOf("ADD", without(wanted, live)),
    ...batchesOf("REMOVE", without(live, wanted)),
  ];
  for (const [index, batch] of batches.entries()) {
    const Status = await send({ FirewallDomainListId, ...batch }, context);
    if (Status === "COMPLETE") continue;
    throw waiting(
      `${nameOf(FirewallDomainListId)}, which is ${Status}`,
      { ...context, waits: 0 },
      { sentDomains: index === batches.length - 1 },
    );
  }
}

const batchesOf = (Operation: "ADD" | "REMOVE", list: string[]) =>
  Array.from({ length: Math.ceil(list.length / BATCH) }, (_, index) => ({
    Operation,
    Domains: list.slice(index * BATCH, (index + 1) * BATCH),
  }));

async function send(
  input: UpdateFirewallDomainsInput,
  context: Context,
): Promise<string> {
  try {
    return (await route53ResolverClient().updateFirewallDomains(input)).Status;
  } catch (error) {
    const known = matchError(error);
    // AWS refuses a change while it still makes another one.
    if (known?.kind === "refused" && Number(context?.waits ?? 0) < 5) {
      throw waiting(
        `another change of ${nameOf(input.FirewallDomainListId)} to end`,
        context,
      );
    }
    throw mapToStandardError(error, { known });
  }
}

async function findByToken(token: string) {
  const lists = await allEntries(async (NextToken) => {
    const page = await route53ResolverClient().listFirewallDomainLists({
      NextToken,
    });
    return { entries: page.FirewallDomainLists, next: page.NextToken };
  });
  return lists.find(({ CreatorRequestId }) => CreatorRequestId === token);
}
