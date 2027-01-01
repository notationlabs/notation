// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  values,
  type WebhookType,
} from "@notation/blueprints-cloudflare/notifications/webhook";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { notifications } from "src/api/notifications";
import {
  readHeaders,
  updateHeaders,
  type WebhookHeader,
} from "../webhook-headers";

export type { WebhookHeader };

export type NotificationsWebhookKey = {
  AccountId: string;
  WebhookId: string;
};

export type NotificationsWebhookUpdateParams = {
  WebhookName: string;
  Headers?: WebhookHeader[];
};

export type NotificationsWebhookCreateParams =
  NotificationsWebhookUpdateParams & {
    AccountId: string;
    Url: string;
    Secret?: string;
  };

export type NotificationsWebhookSchema = {
  Key: NotificationsWebhookKey;
  CreateParams: NotificationsWebhookCreateParams;
  UpdateParams: NotificationsWebhookUpdateParams;
  ReadResult: { WebhookType?: WebhookType };
};

const notificationsWebhook = resource<NotificationsWebhookSchema>({
  type: "cloudflare/notifications/NotificationsWebhook",
  provider: "@notation/cloudflare/resources",
  deletes: "ID, which notification policies use",
});

const notificationsWebhookSchema = notificationsWebhook.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A webhook can't move to another account. Replacing it would delete its ID, which notification policies use. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  WebhookId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  WebhookName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /**
   * The URL that Cloudflare sends the alerts to. It is sensitive, because the
   * URL of a service such as Slack contains a credential.
   */
  Url: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    sensitive: true,
    value: v.pipe(v.string(), v.regex(/^https?:\/\//)),
  },
  /**
   * The secret that Cloudflare sends in the header `cf-webhook-auth`, or in the
   * form that a service such as Datadog expects. Cloudflare never returns it.
   */
  Secret: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    sensitive: true,
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /**
   * At most 10 headers that Cloudflare adds to each delivery. Only a webhook
   * of the type `generic` can have them.
   */
  Headers: {
    propertyType: "param",
    presence: "optional",
    default: [],
    sensitive: { path: ["*", "value"] },
    value: v.pipe(
      v.array(
        v.strictObject({
          name: v.pipe(
            v.string(),
            v.regex(
              /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/,
              "A header name must be 1 to 128 letters, digits or other characters that HTTP allows.",
            ),
          ),
          value: v.pipe(v.string(), v.minLength(1), v.maxLength(4096)),
          secret: v.exactOptional(v.boolean()),
        }),
      ),
      v.maxLength(10, "A webhook can have at most 10 headers."),
      v.check(
        (headers) =>
          new Set(headers.map(({ name }) => name.toLowerCase())).size ===
          headers.length,
        "Headers has a name more than once. Names are compared without case.",
      ),
    ),
  },
  /** The kind of service that Cloudflare recognizes from the URL. */
  WebhookType: {
    propertyType: "computed",
    presence: "optional",
    value: v.picklist(values.type),
  },
} as const);

const keyRequest = (key: NotificationsWebhookKey) => ({
  account_id: key.AccountId,
  webhook_id: key.WebhookId,
});

// The blueprint has no error for a missing webhook.
const isMissing = (error: unknown) => errorMetadata(error)?.status === 404;

/**
 * A URL that Cloudflare sends its notifications to. A notification policy uses
 * it by its `WebhookId`.
 *
 * Follows the blueprint `cloudflare/notifications/webhook` at version 1.0.0.
 */
export const NotificationsWebhook = notificationsWebhookSchema.defineOperations(
  {
    create: async (params) => {
      let id: string | undefined;
      try {
        const webhook = await notifications.createWebhook({
          account_id: params.AccountId,
          name: params.WebhookName,
          url: params.Url,
          secret: params.Secret,
          // Cloudflare accepts headers only for a generic webhook.
          headers: params.Headers?.length ? params.Headers : undefined,
        });
        id = webhook?.id;
      } catch (error) {
        const known = matchError(error, notifications.createWebhook);
        throw mapToStandardCreateError(error, { known });
      }
      if (!id) {
        throw new Error(
          "Create did not return WebhookId. Check the webhooks of the account before you deploy again.",
        );
      }
      return { WebhookId: id };
    },

    // Leaves out the URL. It is immutable, so a difference from the config would
    // plan a replace.
    read: async (key, _context, params) => {
      try {
        const webhook = await notifications.getWebhook(keyRequest(key));
        return {
          ...key,
          WebhookName: webhook.name,
          Headers: readHeaders(webhook.headers, params?.Headers),
          WebhookType: webhook.type,
        };
      } catch (error) {
        if (isMissing(error)) {
          throw new ResourceNotFoundError(
            "Notifications webhook was not found",
          );
        }
        throw mapToStandardError(error);
      }
    },

    // Cloudflare keeps the headers when the request leaves them out. An empty
    // list removes them.
    update: async (key, patch, params) => {
      try {
        await notifications.updateWebhook({
          ...keyRequest(key),
          name: params.WebhookName,
          headers:
            "Headers" in patch
              ? updateHeaders(params.Headers ?? [])
              : undefined,
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key) => {
      try {
        await notifications.deleteWebhook(keyRequest(key));
      } catch (error) {
        if (isMissing(error)) return;
        throw mapToStandardError(error);
      }
    },

    deriveParams: () => ({ AccountId: accountId() }),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this webhook would delete its ID. Notification policies that use the ID would no longer send alerts to it. To change Url or Secret, declare another webhook with a new resource ID instead."
        : undefined,
  },
);

export type NotificationsWebhookInstance = InstanceType<
  typeof NotificationsWebhook
>;
