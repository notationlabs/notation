import { matchError } from "@notation/blueprints-core";
import {
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { codeOf, createOnce } from "src/resources/ec2/shared";

/**
 * Adds a route or a rule to a Client VPN endpoint. EC2 refuses one that already
 * exists. Deploy never takes it over, because someone else may need it.
 */
export async function addEntry(
  name: string,
  context: ResourceOperationContext | undefined,
  add: (ClientToken: string) => Promise<unknown>,
): Promise<void> {
  try {
    await createOnce(context, add);
  } catch (error) {
    if (matchError(error)?.kind === "already exists") {
      throw new Error(
        `The endpoint already has ${name}, and Notation can't confirm that this deployment made it. Delete it in EC2 if you want to deploy this one.`,
        { cause: error },
      );
    }
    if (codeOf(error) === "InvalidClientVpnActiveAssociationNotFound") {
      throw new Error(
        `EC2 can't add ${name} before a subnet is associated with the endpoint. Let this resource wait for it: call dependOn with the EC2ClientVpnTargetNetwork.`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** Returns the entry that a list has, or throws the error for a missing one. */
export function found<T>(name: string, entry: T | undefined): T {
  if (entry) return entry;
  throw new ResourceNotFoundError(`${name} was not found`);
}
