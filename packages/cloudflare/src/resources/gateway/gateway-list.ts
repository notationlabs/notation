// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  GetListOutput,
  ReplaceListInput,
} from "@notation/blueprints-cloudflare/gateway";
import {
  values,
  type ListType,
} from "@notation/blueprints-cloudflare/gateway/list";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { gateway } from "src/api/gateway";
import { isPending } from "src/resources/is-pending";
import { refuseUnset } from "src/resources/refuse-unset";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";

const itemsSchema = v.pipe(
  v.array(
    v.strictObject({
      value: v.pipe(
        v.string(),
        v.regex(
          /^\S(.*\S)?$/,
          "An item's value can't be empty, or start or end with a space.",
        ),
      ),
      /** What the item is. */
      description: v.exactOptional(
        v.pipe(
          v.string(),
          v.nonEmpty("Leave the description out instead of leaving it empty."),
        ),
      ),
    }),
  ),
  // An update without items keeps the live ones, so it couldn't empty the list.
  v.minLength(1, "Items needs at least one item."),
  v.check(
    (items) => new Set(items.map(({ value }) => value)).size === items.length,
    "Items can't have two items with the same value.",
  ),
);

export type GatewayListItem = v.InferOutput<typeof itemsSchema>[number];

// Cloudflare converts an internationalized hostname to Punycode. The blueprint
// doesn't say how it stores other values that it could rewrite, such as
// capitals in a hostname. Deploy would change such a list each time, so config
// must use the form that can't be rewritten.
const storedForms: Partial<Record<ListType, [RegExp, string]>> = {
  DOMAIN: [
    /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/,
    "a hostname in lowercase, without a wildcard, and in Punycode if it has other letters than a to z",
  ],
  URL: [
    /^[\x21-\x7e]+$/,
    "a URL in ASCII, with its hostname in Punycode and its path percent-encoded",
  ],
  EMAIL: [/^[^\sA-Z@]+@[^\sA-Z@]+$/, "an email address in lowercase"],
};

export type GatewayListKey = { AccountId: string; ListId: string };

export type GatewayListUpdateParams = {
  ListName: string;
  Description?: string;
  Items: GatewayListItem[];
};

export type GatewayListCreateParams = GatewayListUpdateParams & {
  AccountId: string;
  Type: ListType;
};

export type GatewayListSchema = {
  Key: GatewayListKey;
  CreateParams: GatewayListCreateParams;
  UpdateParams: GatewayListUpdateParams;
  ReadResult: {};
};

const gatewayList = resource<GatewayListSchema>({
  type: "cloudflare/gateway/GatewayList",
  provider: "@notation/cloudflare/resources",
  deletes: "list ID and items",
});

const gatewayListSchema = gatewayList.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A Gateway list can't move to another account. Replacing it would delete its ID and items. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  /** The list's ID, which Gateway and Access policies use. */
  ListId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The name that the dashboard shows. */
  ListName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.nonEmpty("ListName can't be empty.")),
  },
  /** What kind of values the list has. */
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.type),
  },
  /** What the list is for. Once it is set, it can be changed but not removed. */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.nonEmpty("Leave Description out instead of leaving it empty."),
    ),
  },
  /**
   * All the items of the list, in any order. Deploy removes an item that was
   * added outside notation.
   */
  Items: {
    propertyType: "param",
    presence: "required",
    value: itemsSchema,
  },
} as const);

// The blueprint doesn't say in which order Cloudflare returns the items, so
// params and reads both have them in the order of their values.
const byValue = (a: GatewayListItem, b: GatewayListItem) =>
  a.value < b.value ? -1 : a.value > b.value ? 1 : 0;

/** Checks the items against the type, and returns them in the order of a read. */
function storedItems(
  config: Partial<GatewayListCreateParams>,
): Pick<GatewayListUpdateParams, "Items"> | undefined {
  // The schema reports invalid items.
  if (isPending(config, "Items") || !v.is(itemsSchema, config.Items)) {
    return undefined;
  }
  const form =
    !isPending(config, "Type") && config.Type && storedForms[config.Type];
  const invalid =
    form && config.Items.find(({ value }) => !form[0].test(value));
  if (invalid) {
    throw new Error(
      `The Gateway list item ${JSON.stringify(invalid.value)} must be ${form[1]}.`,
    );
  }
  return { Items: config.Items.toSorted(byValue) };
}

const keyRequest = (key: GatewayListKey) => ({
  account_id: key.AccountId,
  list_id: key.ListId,
});

const listRequest = (
  params: GatewayListUpdateParams,
): Omit<ReplaceListInput, "account_id" | "list_id"> => ({
  name: params.ListName,
  description: params.Description,
  items: params.Items,
});

/** Reads every page of the list's items. */
async function readItems(key: GatewayListKey): Promise<GatewayListItem[]> {
  const items = new Map<string, GatewayListItem>();
  for (let page = 1; ; page++) {
    const known = items.size;
    const { result, result_info } = await gateway.getListItems({
      ...keyRequest(key),
      page,
    });
    for (const { value = "", description } of result ?? []) {
      items.set(value, { value, ...(description && { description }) });
    }
    // The second check ends the loop if an item is deleted during the read.
    if (items.size >= result_info?.total_count || items.size === known) {
      return [...items.values()].sort(byValue);
    }
  }
}

// The blueprint has no error for a missing list.
const isNotFound = (error: unknown) => errorMetadata(error)?.status === 404;

/**
 * A list of values, such as hostnames or email addresses, that Cloudflare
 * Gateway and Access policies can match.
 *
 * Deploy changes the name, the description and the items in place. It refuses
 * a new `Type`, because a replace deletes the ID that the policies use.
 *
 * Follows the blueprint `cloudflare/gateway/list` at version 1.0.0.
 */
export const GatewayList = gatewayListSchema.defineOperations({
  // There is no `find`. A list with the same name could be one that deploy
  // didn't create, and a later destroy would delete it.
  create: async (params) => {
    try {
      const { id } = await gateway.createList({
        account_id: params.AccountId,
        type: params.Type,
        ...listRequest(params),
      });
      if (!id) {
        throw new Error(
          "Create did not return ListId. Check the Gateway lists of the account before retrying.",
        );
      }
      return { ListId: id };
    } catch (error) {
      const known = matchError(error);
      // Deploy would take over the list after a ResourceAlreadyExistsError.
      if (known?.kind === "already exists") throw error;
      throw mapToStandardCreateError(error, { known });
    }
  },

  // Leaves out Type. It can't be updated, so drift in it would ask for a
  // replace.
  read: async (key) => {
    let list: GetListOutput;
    let items: GatewayListItem[];
    try {
      list = await gateway.getList(keyRequest(key));
      items = await readItems(key);
    } catch (error) {
      if (isNotFound(error)) {
        throw new ResourceNotFoundError("Gateway list was not found");
      }
      throw mapToStandardError(error);
    }
    return {
      ...key,
      ListName: list.name,
      Description: list.description || undefined,
      Items: items,
    };
  },

  // The PUT replaces all the items.
  // The PUT removes the description if the request leaves it out.
  update: async (key, patch, params) => {
    let unset: Partial<GatewayListUpdateParams> = {};
    try {
      const list = await gateway.getList(keyRequest(key));
      unset = unsetSettings<GatewayListUpdateParams>(
        patch,
        params,
        { Description: list.description },
        ["Description"],
      );
      await gateway.replaceList({
        ...keyRequest(key),
        ...listRequest({ ...params, ...unset }),
      });
    } catch (error) {
      throw explainUnsetSettings(mapToStandardError(error), unset);
    }
  },

  delete: async (key) => {
    try {
      await gateway.deleteList(keyRequest(key));
    } catch (error) {
      if (isNotFound(error)) return;
      throw mapToStandardError(error);
    }
  },

  // The type of config leaves out each param that is in the return type, so
  // the cast keeps Items.
  deriveParams: ({ config }) =>
    ({ AccountId: accountId(), ...storedItems(config) }) as {
      AccountId: string;
    },

  rejectChange: (previous, desired, { replace }) =>
    replace
      ? "Replacing this Gateway list would delete its ID, which Gateway and Access policies use."
      : refuseUnset(previous, desired, ["Description"]),
});

export type GatewayListInstance = InstanceType<typeof GatewayList>;
