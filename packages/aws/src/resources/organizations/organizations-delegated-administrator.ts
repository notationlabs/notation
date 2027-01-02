// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { findEntry } from "src/resources/utils/find-entry";
import { organizationsClient } from "./client";
import { OrganizationsAccount } from "./organizations-account";
import { accountIdValue, create, read, remove } from "./shared";

const NAME = "OrganizationsDelegatedAdministrator";

export type OrganizationsDelegatedAdministratorKey = {
  AccountId: string;
  ServicePrincipal: string;
};

export type OrganizationsDelegatedAdministratorSchema = {
  Key: OrganizationsDelegatedAdministratorKey;
  CreateParams: OrganizationsDelegatedAdministratorKey;
  UpdateParams: {};
  ReadResult: {};
};

const organizationsDelegatedAdministrator =
  resource<OrganizationsDelegatedAdministratorSchema>({
    type: "aws/organizations/OrganizationsDelegatedAdministrator",
    provider: "@notation/aws/resources/organizations",
    deletes: "control of the service",
    untested: true,
    requireCreateResult: true,
    // The blueprint doesn't say how soon a read finds a new administrator.
    readLagsCreate: true,
    // AWS doesn't remove a delegated administrator from the organization.
    blocksDeleteOf: [OrganizationsAccount.type],
  });

const organizationsDelegatedAdministratorSchema =
  organizationsDelegatedAdministrator.defineSchema({
    /** A member account of the organization, not the management account. */
    AccountId: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: accountIdValue,
    },
    /** The service, such as `guardduty.amazonaws.com`. */
    ServicePrincipal: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[\w+=,.@-]{1,128}$/,
          "Expected a service principal, such as guardduty.amazonaws.com",
        ),
      ),
    },
  } as const);

/**
 * Untested. Replacement is disabled. Lets a member account administer an AWS
 * service for the whole organization. Create fails if the account already does.
 * Delete succeeds if it no longer does.
 *
 * Follows the blueprint `aws/organizations/delegated-administrator` at version
 * 1.0.0.
 */
export const OrganizationsDelegatedAdministrator =
  organizationsDelegatedAdministratorSchema.defineOperations({
    // AWS itself refuses an account that is already registered.
    create: async ({ AccountId, ServicePrincipal }) => {
      await create(
        () =>
          organizationsClient().registerDelegatedAdministrator({
            AccountId,
            ServicePrincipal,
          }),
        `The account ${AccountId} is already a delegated administrator of ${ServicePrincipal}, and Notation can't confirm that this deployment registered it. If you changed the ID of the resource in your code, change it back. Otherwise, leave it out of your code, or deregister the account and deploy again.`,
      );
    },

    read: async (key) => {
      const service = await read(NAME, () =>
        findEntry(
          async (NextToken) => {
            const page =
              await organizationsClient().listDelegatedServicesForAccount({
                AccountId: key.AccountId,
                NextToken,
              });
            return { entries: page.DelegatedServices, next: page.NextToken };
          },
          ({ ServicePrincipal }) => [ServicePrincipal],
          [key.ServicePrincipal],
        ),
      );
      if (!service) throw new ResourceNotFoundError(`${NAME} was not found`);
      return { ...key };
    },

    delete: async ({ AccountId, ServicePrincipal }) => {
      await remove(
        () =>
          organizationsClient().deregisterDelegatedAdministrator({
            AccountId,
            ServicePrincipal,
          }),
        "The account is still a delegated administrator. Check in the service whether something depends on it.",
      );
    },
  });

export type OrganizationsDelegatedAdministratorInstance = InstanceType<
  typeof OrganizationsDelegatedAdministrator
>;
