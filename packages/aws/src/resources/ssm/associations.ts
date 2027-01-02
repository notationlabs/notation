import { mapToStandardError } from "src/resources/utils/errors";
import { systemsManagerClient } from "./client";
import { knownError } from "./errors";

/**
 * Returns the ID of the first association with the value, such as the name of
 * its document. Returns undefined if there is none.
 */
export async function findAssociationId(
  by: "Name" | "AssociationName",
  value: string,
): Promise<string | undefined> {
  const systemsManager = systemsManagerClient();
  let NextToken: string | undefined;
  try {
    do {
      const page = await systemsManager.listAssociations({
        AssociationFilterList: [{ key: by, value }],
        NextToken,
      });
      const found = page.Associations?.find((entry) => entry[by] === value);
      if (found) return found.AssociationId;
      NextToken = page.NextToken || undefined;
    } while (NextToken);
  } catch (error) {
    throw mapToStandardError(error, { known: knownError(error) });
  }
}
