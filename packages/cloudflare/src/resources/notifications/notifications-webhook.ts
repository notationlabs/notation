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
  listHeaders,
  readHeaders,
  updateHeaders,
  type WebhookHeaders,
} from "../webhook-headers";

export type NotificationsWebhookKey = {
  AccountId: string;
  WebhookId: string;
};

export type NotificationsWebhookUpdateParams = WebhookHeaders & {
  WebhookName: string;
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

// The engine finds a changed credential by its path in the params. With the name
// as the key, and secret headers in a map of their own, a header that is new,
// renamed or becomes secret has a new path, so an update receives its value.
const headersSchema = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.regex(
        /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/,
        "A header name must be 1 to 128 letters, digits or other characters that HTTP allows.",
      ),
    ),
    v.pipe(v.string(), v.minLength(1), v.maxLength(4096)),
  ),
  v.check(
    (headers) => Object.keys(headers).length <= 10,
    "A webhook can have at most 10 headers.",
  ),
  v.check((headers) => {
    const names = Object.keys(headers).map((name) => name.toLowerCase());
    return new Set(names).size === names.length;
  }, "A header name is used more than once. Names are compared without case."),
);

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
   * The headers that Cloudflare adds to each delivery, by name. A webhook can
   * have at most 10, including `SecretHeaders`, and only if its type is
   * `generic`. Cloudflare returns the values to everyone who can read the
   * webhook.
   */
  Headers: {
    propertyType: "param",
    presence: "optional",
    default: {},
    sensitive: { path: ["*"] },
    value: headersSchema,
  },
  /**
   * The headers whose values Cloudflare hides, by name. Required for
   * `Authorization`, `CF-Access-Client-Secret` and a value from a credential.
   */
  SecretHeaders: {
    propertyType: "param",
    presence: "optional",
    default: {},
    sensitive: { path: ["*"] },
    value: headersSchema,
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
      const headers = listHeaders(params);
      let id: string | undefined;
      try {
        const webhook = await notifications.createWebhook({
          account_id: params.AccountId,
          name: params.WebhookName,
          url: params.Url,
          secret: params.Secret,
          // Cloudflare accepts headers only for a generic webhook.
          headers: headers.length ? headers : undefined,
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
          ...readHeaders(webhook.headers, params),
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
            "Headers" in patch || "SecretHeaders" in patch
              ? await updateHeaders(
                  params,
                  async () =>
                    (await notifications.getWebhook(keyRequest(key))).headers,
                )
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
