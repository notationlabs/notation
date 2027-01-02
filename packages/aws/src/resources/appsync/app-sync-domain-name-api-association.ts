// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { keepContext, waiting } from "src/resources/utils/wait";
import { appSyncClient } from "./client";
import { detailsOf, sendCreate, waitAtFirst, type Context } from "./shared";

const NAME = "AppSyncDomainNameApiAssociation";

export type AppSyncDomainNameApiAssociationKey = { DomainName: string };

export type AppSyncDomainNameApiAssociationUpdateParams = { ApiId: string };

export type AppSyncDomainNameApiAssociationSchema = {
  Key: AppSyncDomainNameApiAssociationKey;
  CreateParams: AppSyncDomainNameApiAssociationKey &
    AppSyncDomainNameApiAssociationUpdateParams;
  UpdateParams: AppSyncDomainNameApiAssociationUpdateParams;
  ReadResult: {};
};

const domainNameApiAssociation =
  resource<AppSyncDomainNameApiAssociationSchema>({
    type: "aws/appsync/AppSyncDomainNameApiAssociation",
    provider: "@notation/aws/resources/appsync",
    deletes: false,
    untested: true,
    requireCreateResult: true,
  });

/**
 * Untested. Replacement is disabled. The API that answers at a domain name.
 * Create fails if the domain name already has an API, and deploy doesn't take
 * it over. If someone else connects one between the read and the create, deploy
 * overwrites it.
 *
 * Follows the blueprint `aws/appsync/domain-name-api-association` at version
 * 1.0.0.
 */
export const AppSyncDomainNameApiAssociation = domainNameApiAssociation
  .defineSchema({
    /** The name of an `AppSyncDomainName`, in lowercase. */
    DomainName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.maxLength(253),
        v.regex(
          /^(\*[a-z0-9_-]*\.)?([a-z0-9_-]+\.)+[a-z0-9_-]+$/,
          "Expected a domain name in lowercase, such as graphql.example.com",
        ),
      ),
    },
    /** The ID of a GraphQL API or an Event API that isn't private. */
    ApiId: {
      propertyType: "param",
      presence: "required",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: ({ DomainName, ApiId }, context) =>
      keepContext(context, async () => {
        if (createdKey(context) === undefined) {
          const live = await orMissing(readAssociation(DomainName));
          // After a lost answer, the domain can already have this API.
          const sent = context?.free && live?.apiId === ApiId;
          if (live && !sent) {
            throw new Error(
              `The domain name ${DomainName} is already connected to the API ${live.apiId}, and Notation can't confirm that this deployment did that. If you changed the ID of the resource in your code, change it back. Otherwise, disconnect the API in AppSync and deploy again only if nobody uses it at this domain name.`,
            );
          }
          if (!sent) {
            await sendCreate(`the domain name ${DomainName}`, context, () =>
              associate(DomainName, ApiId),
            );
          }
        }
        await finishLongCreate(NAME, DomainName, context, async (current) => {
          waitAtFirst(`AppSync to connect ${DomainName}`, current);
          await finished(DomainName, current);
        });
      }),

    read: async ({ DomainName }, context) => {
      checkCreated(NAME, DomainName);
      const live = await readAssociation(DomainName);
      if (live.associationStatus === "PROCESSING") {
        throw waiting(`AppSync to connect ${DomainName}`, context);
      }
      return {
        DomainName,
        // An empty ID makes deploy connect the API again.
        ApiId: live.associationStatus === "FAILED" ? "" : live.apiId,
      };
    },

    update: ({ DomainName }, _patch, { ApiId }, _state, context) =>
      keepContext(context, async () => {
        if (context?.updated) return finished(DomainName, context);
        // AppSync refuses a change while it works on an earlier one.
        await settled(DomainName, context);
        await change(() => associate(DomainName, ApiId));
        throw waiting(`AppSync to connect ${DomainName}`, context, {
          updated: true,
        });
      }),

    delete: ({ DomainName }, _state, context) =>
      keepContext(context, async () => {
        if (!(await orMissing(settled(DomainName, context)))) return;
        await remove(() =>
          appSyncClient().disassociateApi({ domainName: DomainName }),
        );
      }),
  });

export type AppSyncDomainNameApiAssociationInstance = InstanceType<
  typeof AppSyncDomainNameApiAssociation
>;

const associate = (domainName: string, apiId: string) =>
  appSyncClient().associateApi({ domainName, apiId });

async function readAssociation(domainName: string) {
  const { apiAssociation } = await readOrMissing(NAME, () =>
    appSyncClient().getApiAssociation({ domainName }),
  );
  if (!apiAssociation) throw new ResourceNotFoundError(`${NAME} was not found`);
  return apiAssociation;
}

/** Returns the association once AppSync has finished its last change. */
async function settled(domainName: string, context: Context) {
  const live = await readAssociation(domainName);
  if (live.associationStatus === "PROCESSING") {
    throw waiting(`AppSync to connect ${domainName}`, context);
  }
  return live;
}

/** Waits for the change that deploy has made, and throws if it has failed. */
async function finished(domainName: string, context: Context): Promise<void> {
  const live = await settled(domainName, context);
  if (live.associationStatus === "FAILED") {
    throw new Error(
      `AppSync couldn't connect the domain name ${domainName} to the API ${live.apiId}${detailsOf(live.deploymentDetail)}`,
    );
  }
}
