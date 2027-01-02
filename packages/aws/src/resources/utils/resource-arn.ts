import { awsPartition } from "@notation/utils";
import { region } from "../config";
import { getAwsAccountId } from "../context";

/**
 * Throws if the ARN of a resource can't contain one of the values. A name such
 * as `a/b` or `*` could make it the ARN of another resource.
 */
export function checkArnParts(parts: Record<string, string>): void {
  for (const [name, value] of Object.entries(parts)) {
    if (/^[\w.@+=,-]+$/.test(value)) continue;
    throw new Error(
      `Deploy finds the tags of this resource by its ARN, so ${name} can contain only letters, digits and . _ - @ + = and commas. It is ${JSON.stringify(value)}.`,
    );
  }
}

/**
 * Returns the ARN of a resource in the partition, the region and the account of
 * this run. The template is such as
 * `arn:{partition}:glue:{region}:{account}:job/{Name}`.
 */
export async function resourceArn(
  template: string,
  parts: Record<string, string>,
): Promise<string> {
  checkArnParts(parts);
  const values: Record<string, string> = {
    ...parts,
    partition: awsPartition(region()),
    region: region(),
    account: await getAwsAccountId(),
  };
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`The ARN needs ${name}`);
    return value;
  });
}
