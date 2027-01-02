// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { optionalPackage } from "src/resources/utils/optional-package";
import { systemsManagerClient } from "./client";
import { ssmCalls } from "./errors";

const values = (
  await optionalPackage(
    "ssm",
    () => import("@notation/blueprints-aws-ssm/default-patch-baseline"),
  )
).values;

const NAME = "SystemsManagerDefaultPatchBaseline";

type OperatingSystem = (typeof values)["OperatingSystem"][number];

export type SystemsManagerDefaultPatchBaselineKey = {
  OperatingSystem: OperatingSystem;
};

export type SystemsManagerDefaultPatchBaselineUpdateParams = {
  BaselineId: string;
  Replaces?: string;
};

export type SystemsManagerDefaultPatchBaselineCreateParams =
  SystemsManagerDefaultPatchBaselineKey &
    SystemsManagerDefaultPatchBaselineUpdateParams;

export type SystemsManagerDefaultPatchBaselineSchema = {
  Key: SystemsManagerDefaultPatchBaselineKey;
  CreateParams: SystemsManagerDefaultPatchBaselineCreateParams;
  UpdateParams: SystemsManagerDefaultPatchBaselineUpdateParams;
  ReadResult: {};
};

const baselineId = v.pipe(
  v.string(),
  v.regex(
    /^(arn:[a-zA-Z0-9_\-:]+:patchbaseline\/)?pb-[0-9a-f]{17}$/,
    "Expected the ID of a patch baseline, such as pb-0123456789abcdef0, or the ARN of one of AWS",
  ),
);

/**
 * Untested. Replacement is disabled. The patch baseline for the servers of an
 * operating system that are in no patch group. An account has one for each
 * system and region. Create fails if someone has already chosen another baseline
 * than the one of AWS, unless `Replaces` names it. Delete goes back to the
 * baseline of AWS, unless someone else has chosen another one.
 *
 * Follows the blueprints `aws/ssm/default-patch-baseline` at version 1.0.0 and
 * `aws/ssm/patch-baseline` at version 1.0.0.
 */
export const SystemsManagerDefaultPatchBaseline =
  resource<SystemsManagerDefaultPatchBaselineSchema>({
    type: "aws/ssm/SystemsManagerDefaultPatchBaseline",
    provider: "@notation/aws/resources/ssm",
    deletes: false,
    untested: true,
    requireCreateResult: true,
  })
    .defineSchema({
      OperatingSystem: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: v.picklist(values.OperatingSystem),
      },
      /** The baseline, which has to be for the same operating system. */
      BaselineId: {
        propertyType: "param",
        presence: "required",
        value: baselineId,
      },
      /**
       * The baseline that is the default before the create. It says that this
       * deployment can take its place. Nothing uses it after the create.
       */
      Replaces: {
        propertyType: "param",
        presence: "optional",
        value: baselineId,
      },
    } as const)
    .defineOperations({
      // AWS has no conditional write. A default that someone chooses between
      // the read and the write is replaced.
      create: async ({ OperatingSystem, BaselineId, Replaces }) => {
        await checkSystem(BaselineId, OperatingSystem);
        const live = await defaultBaseline(OperatingSystem);
        if (
          live !== undefined &&
          !sameBaseline(live, Replaces) &&
          !sameBaseline(live, await baselineOfAws(OperatingSystem))
        ) {
          throw new Error(
            `The patch baseline ${live} is already the default for ${OperatingSystem}, and Notation can't confirm that this deployment chose it. If it may manage the default, set Replaces to "${live}" and deploy again.`,
          );
        }
        await ssmCalls.create(() => register(BaselineId));
      },

      // Replaces is left out, because AWS doesn't know it.
      read: async ({ OperatingSystem }, _context, params) => {
        const live = await defaultBaseline(OperatingSystem);
        if (live === undefined) {
          throw new ResourceNotFoundError(`${NAME} was not found`);
        }
        return {
          OperatingSystem,
          BaselineId: sameBaseline(live, params?.BaselineId)
            ? params!.BaselineId
            : live,
        };
      },

      update: async ({ OperatingSystem }, patch, { BaselineId }) => {
        if (!("BaselineId" in patch)) return;
        await checkSystem(BaselineId, OperatingSystem);
        await ssmCalls.change(() => register(BaselineId));
      },

      delete: async ({ OperatingSystem }, { BaselineId }) => {
        const live = await defaultBaseline(OperatingSystem);
        if (!sameBaseline(live, BaselineId)) return;
        const original = await baselineOfAws(OperatingSystem);
        if (sameBaseline(live, original)) return;
        await ssmCalls.change(() => register(original));
      },
    });

export type SystemsManagerDefaultPatchBaselineInstance = InstanceType<
  typeof SystemsManagerDefaultPatchBaseline
>;

const register = (BaselineId: string) =>
  systemsManagerClient().registerDefaultPatchBaseline({ BaselineId });

/** AWS names its own baselines by ARN, and those of the account by ID. */
const sameBaseline = (a: string | undefined, b: string | undefined) =>
  a !== undefined && a.split("/").at(-1) === b?.split("/").at(-1);

async function defaultBaseline(
  OperatingSystem: OperatingSystem,
): Promise<string | undefined> {
  const { BaselineId } = await ssmCalls.change(() =>
    systemsManagerClient().getDefaultPatchBaseline({ OperatingSystem }),
  );
  return BaselineId || undefined;
}

/**
 * AWS takes the operating system from the baseline. So a baseline for another
 * system would change the default of that system.
 */
async function checkSystem(
  BaselineId: string,
  wanted: OperatingSystem,
): Promise<void> {
  const { OperatingSystem } = await ssmCalls.change(() =>
    systemsManagerClient().getPatchBaseline({ BaselineId }),
  );
  if (OperatingSystem !== wanted) {
    throw new Error(
      `The patch baseline ${BaselineId} is for ${OperatingSystem}, so it can't be the default for ${wanted}.`,
    );
  }
}

/**
 * Returns the ARN of the baseline that AWS uses until someone chooses another.
 * Windows has more baselines of AWS, whose names have another end.
 */
async function baselineOfAws(
  OperatingSystem: OperatingSystem,
): Promise<string> {
  const found: string[] = [];
  let NextToken: string | undefined;
  do {
    const page = await ssmCalls.change(() =>
      systemsManagerClient().describePatchBaselines({
        Filters: [
          { Key: "OWNER", Values: ["AWS"] },
          { Key: "OPERATING_SYSTEM", Values: [OperatingSystem] },
        ],
        NextToken,
      }),
    );
    for (const baseline of page.BaselineIdentities ?? []) {
      if (/^AWS-\w*DefaultPatchBaseline$/.test(baseline.BaselineName)) {
        found.push(baseline.BaselineId);
      }
    }
    NextToken = page.NextToken || undefined;
  } while (NextToken);
  if (found.length !== 1) {
    throw new Error(
      `Expected one default patch baseline of AWS for ${OperatingSystem}, but found ${found.length}. Choose the default in Systems Manager yourself.`,
    );
  }
  return found[0]!;
}
