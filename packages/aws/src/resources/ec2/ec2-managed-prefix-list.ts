// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  checkProgress,
  deleteAndWait,
  listChanges,
  makeChanges,
  refuseReplace,
  some,
  type Step,
} from "src/resources/ec2/changes";
import { ipv4Cidr, ipv6Cidr } from "src/resources/ec2/cidr";
import { ec2Client } from "src/resources/ec2/client";
import {
  createOnce,
  readOne,
  readOrMissing,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";

export type EC2ManagedPrefixListEntry = { Cidr: string; Description?: string };

export type EC2ManagedPrefixListUpdateParams = {
  PrefixListName: string;
  MaxEntries: number;
  Entries?: EC2ManagedPrefixListEntry[];
  Tags?: Tags;
};

export type EC2ManagedPrefixListCreateParams =
  EC2ManagedPrefixListUpdateParams & { AddressFamily: "IPv4" | "IPv6" };

export type EC2ManagedPrefixListSchema = {
  Key: { PrefixListId: string };
  CreateParams: EC2ManagedPrefixListCreateParams;
  UpdateParams: EC2ManagedPrefixListUpdateParams;
  ReadResult: { PrefixListArn?: string };
};

const ec2ManagedPrefixList = resource<EC2ManagedPrefixListSchema>({
  type: "aws/ec2/EC2ManagedPrefixList",
  provider: "@notation/aws/resources/ec2",
  deletes: ({ Entries }) =>
    Entries ? false : "the entries of the prefix list, which aren't in code",
  readLagsCreate: true,
});

const entry = v.strictObject({
  Cidr: v.pipe(
    v.string(),
    v.rawCheck(({ dataset, addIssue }) => {
      if (!dataset.typed) return;
      const range = dataset.value.includes(":") ? ipv6Cidr : ipv4Cidr;
      const { issues } = v.safeParse(range, dataset.value);
      if (issues) addIssue({ message: issues[0].message });
    }),
  ),
  Description: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(255))),
});

const ec2ManagedPrefixListSchema = ec2ManagedPrefixList.defineSchema({
  PrefixListId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  PrefixListName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.minLength(1),
      v.maxLength(255),
      v.regex(
        /^(?!com\.amazonaws)/,
        "Expected a name that doesn't start with com.amazonaws",
      ),
    ),
  },
  AddressFamily: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(["IPv4", "IPv6"]),
  },
  /**
   * How many entries the list can have. Each security group or route table that
   * uses the list counts all of them towards its own limit.
   */
  MaxEntries: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
  },
  /** Deploy leaves the entries alone if this is left out. */
  Entries: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(entry),
      v.maxLength(100),
      v.check(
        (entries) =>
          new Set(entries.map(({ Cidr }) => Cidr)).size === entries.length,
        "Expected each Cidr only once",
      ),
    ),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  PrefixListArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * A set of address ranges that security groups and route tables can use. Deploy
 * changes the entries in place, and waits until EC2 has made each new version.
 *
 * Follows the blueprint `aws/ec2/managed-prefix-list` at version 1.0.0.
 */
export const EC2ManagedPrefixList = ec2ManagedPrefixListSchema.defineOperations(
  {
    create: async ({ Tags, Entries, ...params }, context) => {
      const { PrefixList } = await createOnce(context, (ClientToken) =>
        ec2Client().createManagedPrefixList({
          ...params,
          Entries: some(Entries ?? []),
          ClientToken,
          TagSpecifications: tagSpecifications(Tags, "prefix-list"),
        }),
      );
      return { PrefixListId: PrefixList.PrefixListId };
    },

    // The address family is left out, because EC2 can't change it.
    read: async (key, context, params) => {
      const list = await describe(key.PrefixListId);
      checkProgress(key.PrefixListId, list, context);
      return inConfigOrder(
        {
          ...key,
          PrefixListName: list.PrefixListName,
          MaxEntries: list.MaxEntries,
          ...(params?.Entries && {
            Entries: await readEntries(key.PrefixListId),
          }),
          Tags: tagsOfList(list.Tags, "Key", "Value"),
          PrefixListArn: list.PrefixListArn,
        },
        params,
        ["Entries"],
      );
    },

    update: async (key, patch, params, _state, context) => {
      const live = await makeChanges(
        key.PrefixListId,
        context,
        async (at) => {
          const list = await describe(key.PrefixListId);
          checkProgress(key.PrefixListId, list, at);
          const entries =
            params.Entries && (await readEntries(key.PrefixListId));
          return { ...list, entries };
        },
        (list) => nextChange(list, params),
      );
      if ("Tags" in patch) {
        const current = tagsOfList(live.Tags, "Key", "Value");
        await setTags(key.PrefixListId, current, params.Tags ?? {});
      }
    },

    delete: (key, _state, context) =>
      deleteAndWait(key.PrefixListId, context, {
        send: () => ec2Client().deleteManagedPrefixList(key),
        read: async (at) =>
          checkProgress(key.PrefixListId, await describe(key.PrefixListId), at),
      }),

    rejectChange: refuseReplace(
      "Replacing this prefix list would give it another ID, and cut off the traffic that the rules and routes with the old one allow. Declare another list with its own ID, use it in the rules and routes, then remove this one.",
    ),

    deriveParams: ({ config }) => {
      const { Entries, AddressFamily, MaxEntries } = config;
      if (!Array.isArray(Entries)) return {};
      if (typeof MaxEntries === "number" && Entries.length > MaxEntries) {
        throw new Error(
          `Entries has ${Entries.length} ranges, but MaxEntries is ${MaxEntries}.`,
        );
      }
      for (const { Cidr } of Entries) {
        // At plan, these can be references to outputs.
        if (typeof Cidr !== "string" || typeof AddressFamily !== "string") {
          continue;
        }
        if (Cidr.includes(":") !== (AddressFamily === "IPv6")) {
          throw new Error(`${Cidr} isn't an ${AddressFamily} range.`);
        }
      }
      return {};
    },
  },
);

export type EC2ManagedPrefixListInstance = InstanceType<
  typeof EC2ManagedPrefixList
>;

type List = Awaited<ReturnType<typeof describe>> & {
  entries?: EC2ManagedPrefixListEntry[];
};

/**
 * Returns the next change. EC2 takes `MaxEntries` and the entries in separate
 * calls, so a list grows before it gets entries, and shrinks after it lost some.
 */
function nextChange(
  list: List,
  params: EC2ManagedPrefixListUpdateParams,
): Step | undefined {
  const ec2 = ec2Client();
  const { PrefixListId, Version } = list;
  const resize = {
    name: "MaxEntries",
    send: () =>
      ec2.modifyManagedPrefixList({
        PrefixListId,
        MaxEntries: params.MaxEntries,
      }),
  };
  if (params.PrefixListName !== list.PrefixListName) {
    return {
      name: "PrefixListName",
      send: () =>
        ec2.modifyManagedPrefixList({
          PrefixListId,
          PrefixListName: params.PrefixListName,
        }),
    };
  }
  if (params.MaxEntries > list.MaxEntries) return resize;
  if (params.Entries && list.entries) {
    const { added, removed } = listChanges(
      list.entries,
      params.Entries,
      ({ Cidr, Description }) => JSON.stringify([Cidr, Description ?? null]),
    );
    if (added.length + removed.length > 0) {
      if (list.IpamPrefixListResolverSyncEnabled) {
        throw new Error(
          `IPAM keeps the entries of ${PrefixListId} up to date, so deploy doesn't change them. Remove Entries from your code.`,
        );
      }
      // A range whose description changes has to leave the list first.
      const again = new Set(added.map(({ Cidr }) => Cidr));
      const replaced = removed.filter(({ Cidr }) => again.has(Cidr));
      const change = (
        name: string,
        add: EC2ManagedPrefixListEntry[],
        remove: EC2ManagedPrefixListEntry[],
      ): Step => ({
        name,
        send: () =>
          ec2.modifyManagedPrefixList({
            PrefixListId,
            CurrentVersion: Version,
            AddEntries: some(add),
            RemoveEntries: some(remove.map(({ Cidr }) => ({ Cidr }))),
          }),
      });
      if (replaced.length > 0) {
        return change("ranges with another description", [], replaced);
      }
      const name = `entries after version ${Version}`;
      // EC2 takes at most 100 entries in a request. New ones wait for the last
      // request, when they fit in the list.
      return removed.length > 100
        ? change(name, [], removed.slice(0, 100))
        : change(name, added, removed);
    }
  }
  if (params.MaxEntries < list.MaxEntries) return resize;
  return undefined;
}

async function describe(id: string) {
  const list = await readOne("The prefix list", async () => {
    const { PrefixLists } = await ec2Client().describeManagedPrefixLists({
      PrefixListIds: [id],
    });
    return PrefixLists;
  });
  if (list.State === "delete-complete") {
    throw new ResourceNotFoundError("The prefix list was deleted");
  }
  return list;
}

async function readEntries(
  PrefixListId: string,
): Promise<EC2ManagedPrefixListEntry[]> {
  const entries: EC2ManagedPrefixListEntry[] = [];
  const tokens = new Set<string>();
  let NextToken: string | undefined;
  do {
    const page = await readOrMissing("The prefix list", () =>
      ec2Client().getManagedPrefixListEntries({ PrefixListId, NextToken }),
    );
    // The blueprint's type of the answer has no members for an entry.
    for (const { Cidr, Description } of (page.Entries ??
      []) as Partial<EC2ManagedPrefixListEntry>[]) {
      if (Cidr) entries.push({ Cidr, ...(Description && { Description }) });
    }
    NextToken = page.NextToken || undefined;
    if (NextToken && tokens.has(NextToken)) {
      throw new Error("The entries of the prefix list returned a page again");
    }
    if (NextToken) tokens.add(NextToken);
  } while (NextToken);
  return entries;
}
