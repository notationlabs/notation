import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { flagship } from "src/api/flagship";
import { refuseReplace } from "src/resources/refuse-replace";

type FlagshipAppKey = { AccountId: string; AppId: string };

type FlagshipAppUpdateParams = { AppName: string };

export type FlagshipAppSchema = {
  Key: FlagshipAppKey;
  CreateParams: FlagshipAppUpdateParams & { AccountId: string };
  UpdateParams: FlagshipAppUpdateParams;
  ReadResult: {};
};

const flagshipApp = resource<FlagshipAppSchema>({
  type: "cloudflare/flagship/FlagshipApp",
  provider: "@notation/cloudflare/resources",
  deletes: "feature flags",
});

const flagshipAppSchema = flagshipApp.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this Flagship app was created in the account ${previous}. An app can't move to another account, and replacing it would delete its feature flags. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}. To deploy to the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  AppId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The app's name: 1 to 64 letters, digits, hyphens and underscores. Two apps
   * can have the same name.
   */
  AppName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      // Cloudflare also accepts whitespace around the name, but removes it, so
      // a read would differ from the config.
      v.regex(
        /^[a-zA-Z0-9_-]{1,64}$/,
        "A Flagship app name must be 1 to 64 letters, digits, hyphens and underscores.",
      ),
    ),
  },
} as const);

const keyRequest = (key: FlagshipAppKey) => ({
  account_id: key.AccountId,
  app_id: key.AppId,
});

/**
 * A Cloudflare Flagship app, which contains feature flags. A new name renames
 * the app in place, and keeps its ID and flags. Delete deletes the app and its
 * flags. Cloudflare refuses to delete an app while the latest uploaded version
 * of a Worker binds it.
 *
 * Follows the blueprint `cloudflare/flagship/app` at version 1.0.0.
 */
export const FlagshipApp = flagshipAppSchema.defineOperations({
  // There is no `find`. Names aren't unique, so an app with the same name could
  // be one that deploy didn't create, and a later destroy would delete it and
  // its flags. When the outcome of a create is unknown, the next deploy creates
  // the app again, and warns that the first one may exist.
  create: async (params) => {
    try {
      const { id } = await flagship.createApp({
        account_id: params.AccountId,
        name: params.AppName,
      });
      return { AppId: id };
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
  },

  read: async (key) => {
    try {
      const { name } = await flagship.getApp(keyRequest(key));
      return { AccountId: key.AccountId, AppId: key.AppId, AppName: name };
    } catch (error) {
      const known = matchError(error, flagship.getApp);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("Flagship app was not found");
  },

  update: async (key, _patch, params) => {
    try {
      await flagship.updateApp({ ...keyRequest(key), name: params.AppName });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async (key) => {
    try {
      await flagship.deleteApp(keyRequest(key));
    } catch (error) {
      const known = matchError(error, flagship.deleteApp);
      if (known?.kind === "not found") return;
      if (known?.kind === "refused") {
        // Cloudflare's message names the Workers.
        const { message } = error as Error;
        throw new ResourceDeletionRefusedError(
          `${message}. Cloudflare checks the latest uploaded version of each Worker, also when that version isn't deployed. Upload a version without the binding to the app, or delete the Worker, then try again.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: refuseReplace(
    "Replacing this Flagship app would delete it and its feature flags.",
  ),

  deriveParams: () => ({ AccountId: accountId() }),
});

export type FlagshipAppInstance = InstanceType<typeof FlagshipApp>;
