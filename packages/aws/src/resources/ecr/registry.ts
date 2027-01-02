import { ResourceCreationUnknownError } from "@notation/resource";

/**
 * The error for a setting of the registry that someone has already set. A
 * registry has each setting once, so a write would replace theirs.
 */
export const registrySettingTaken = (what: string, steps: string) =>
  new Error(
    `The ECR registry already has ${what}, and Notation can't confirm that this deployment created it. A registry has one for each account and Region. If you changed the ID of the resource in your code, change it back. Otherwise, copy what you need into your code, ${steps} and deploy again.`,
  );

/** Returns the ID of the registry that a call answered for. */
export function registryIdOf(output: { registryId?: string }): string {
  if (output.registryId) return output.registryId;
  throw new ResourceCreationUnknownError(
    "ECR returned no registry ID. Check the settings of the registry before you deploy again.",
  );
}
