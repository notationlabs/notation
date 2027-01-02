// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type {
  CreatePatchBaselineInput,
  GetPatchBaselineOutput,
} from "@notation/blueprints-aws-ssm";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, type Tags } from "src/resources/utils/tags";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { systemsManagerClient } from "./client";
import { knownError } from "./errors";
import { readTags, writeTags } from "./tags";

const values = (
  await optionalPackage(
    "ssm",
    () => import("@notation/blueprints-aws-ssm/patch-baseline"),
  )
).values;

const strings = (min: number, max: number, length: number) =>
  v.pipe(
    v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(length))),
    v.minLength(min),
    v.maxLength(max),
  );

const patchFilters = v.pipe(
  v.array(
    v.object({
      Key: v.picklist(values["GlobalFilters.PatchFilters[].Key"]),
      Values: strings(1, 20, 64),
    }),
  ),
  v.maxLength(4),
);
const globalFilters = v.object({ PatchFilters: patchFilters });
const approvalRules = v.object({
  PatchRules: v.pipe(
    v.array(
      v.object({
        /** The patches that the rule approves. */
        PatchFilterGroup: v.object({ PatchFilters: patchFilters }),
        ComplianceLevel: v.optional(
          v.picklist(values["ApprovalRules.PatchRules[].ComplianceLevel"]),
        ),
        /** The days from the release of a patch to its approval. */
        ApproveAfterDays: v.optional(
          v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(360)),
        ),
        /** Approves the patches released up to this date, as `YYYY-MM-DD`. */
        ApproveUntilDate: v.optional(
          v.pipe(v.string(), v.minLength(1), v.maxLength(10)),
        ),
        EnableNonSecurity: v.optional(v.boolean()),
      }),
    ),
    v.maxLength(10),
  ),
});
const sources = v.pipe(
  v.array(
    v.object({
      Name: v.pipe(v.string(), v.regex(/^[a-zA-Z0-9_\-.]{3,50}$/)),
      Products: strings(1, 20, 128),
      Configuration: v.pipe(v.string(), v.minLength(1), v.maxLength(1_024)),
    }),
  ),
  v.maxLength(20),
);

type ApprovalRules = v.InferOutput<typeof approvalRules>;

export type SystemsManagerPatchBaselineKey = { BaselineId: string };

export type SystemsManagerPatchBaselineUpdateParams = {
  Name: string;
  Description?: string;
  GlobalFilters?: v.InferOutput<typeof globalFilters>;
  ApprovalRules?: ApprovalRules;
  ApprovedPatches?: string[];
  ApprovedPatchesComplianceLevel?: (typeof values)["ApprovedPatchesComplianceLevel"][number];
  ApprovedPatchesEnableNonSecurity?: boolean;
  RejectedPatches?: string[];
  RejectedPatchesAction?: (typeof values)["RejectedPatchesAction"][number];
  Sources?: v.InferOutput<typeof sources>;
  AvailableSecurityUpdatesComplianceStatus?: (typeof values)["AvailableSecurityUpdatesComplianceStatus"][number];
  Tags?: Tags;
};

export type SystemsManagerPatchBaselineCreateParams =
  SystemsManagerPatchBaselineUpdateParams & {
    OperatingSystem?: (typeof values)["OperatingSystem"][number];
  };

export type SystemsManagerPatchBaselineSchema = {
  Key: SystemsManagerPatchBaselineKey;
  CreateParams: SystemsManagerPatchBaselineCreateParams;
  UpdateParams: SystemsManagerPatchBaselineUpdateParams;
  ReadResult: {};
};

const systemsManagerPatchBaseline = resource<SystemsManagerPatchBaselineSchema>(
  {
    type: "aws/ssm/SystemsManagerPatchBaseline",
    provider: "@notation/aws/resources/ssm",
    deletes: false,
    untested: true,
  },
);

// What a read returns for a field that was never set.
const DEFAULTS = {
  GlobalFilters: { PatchFilters: [] },
  ApprovalRules: { PatchRules: [] },
  ApprovedPatches: [],
  ApprovedPatchesComplianceLevel: "UNSPECIFIED",
  ApprovedPatchesEnableNonSecurity: false,
  RejectedPatches: [],
  RejectedPatchesAction: "ALLOW_AS_DEPENDENCY",
  Sources: [],
} satisfies Partial<SystemsManagerPatchBaselineUpdateParams>;

const systemsManagerPatchBaselineSchema =
  systemsManagerPatchBaseline.defineSchema({
    BaselineId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    Name: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.string(),
        v.regex(
          /^[a-zA-Z0-9_\-.]{3,128}$/,
          "Expected 3 to 128 letters, digits and _ - .",
        ),
      ),
    },
    OperatingSystem: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.picklist(values.OperatingSystem),
      default: "WINDOWS",
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(1_024)),
    },
    /** The patches that the baseline includes. */
    GlobalFilters: {
      propertyType: "param",
      presence: "optional",
      value: globalFilters,
      default: DEFAULTS.GlobalFilters,
    },
    /** The rules that approve patches. */
    ApprovalRules: {
      propertyType: "param",
      presence: "optional",
      value: approvalRules,
      default: DEFAULTS.ApprovalRules,
    },
    ApprovedPatches: {
      propertyType: "param",
      presence: "optional",
      value: strings(0, 50, 100),
      default: DEFAULTS.ApprovedPatches,
    },
    ApprovedPatchesComplianceLevel: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.ApprovedPatchesComplianceLevel),
      default: DEFAULTS.ApprovedPatchesComplianceLevel,
    },
    ApprovedPatchesEnableNonSecurity: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
      default: DEFAULTS.ApprovedPatchesEnableNonSecurity,
    },
    RejectedPatches: {
      propertyType: "param",
      presence: "optional",
      value: strings(0, 50, 100),
      default: DEFAULTS.RejectedPatches,
    },
    RejectedPatchesAction: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.RejectedPatchesAction),
      default: DEFAULTS.RejectedPatchesAction,
    },
    /** Other repositories for the patches of Linux nodes. */
    Sources: {
      propertyType: "param",
      presence: "optional",
      value: sources,
      default: DEFAULTS.Sources,
    },
    /** Windows Server only. The status of security updates that aren't approved. */
    AvailableSecurityUpdatesComplianceStatus: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.AvailableSecurityUpdatesComplianceStatus),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      value: tagsValue,
      default: {},
    },
  } as const);

/**
 * Untested. Replacement is disabled. The rules for which patches Patch Manager
 * installs on the nodes of an operating system. AWS refuses to delete a
 * baseline that is registered for a patch group.
 *
 * Follows the blueprint `aws/ssm/patch-baseline` at version 1.0.0.
 */
export const SystemsManagerPatchBaseline =
  systemsManagerPatchBaselineSchema.defineOperations({
    create: async (params) => {
      try {
        const { BaselineId } = await systemsManagerClient().createPatchBaseline(
          {
            ...baselineRequest(params),
            OperatingSystem: params.OperatingSystem,
            Tags: tagList(params.Tags, "Key", "Value"),
          },
        );
        if (!BaselineId) {
          throw new Error(
            "Create did not return BaselineId. Check Systems Manager before retrying.",
          );
        }
        return { BaselineId };
      } catch (error) {
        throw mapToStandardCreateError(error, { known: knownError(error) });
      }
    },

    // OperatingSystem is left out, because a difference in it would replace
    // the baseline. AWS can't change it, so it can't drift.
    read: async ({ BaselineId }, _context, params) => {
      const baseline = await getBaseline(BaselineId);
      return {
        BaselineId,
        Name: baseline.Name,
        Description: baseline.Description || undefined,
        GlobalFilters: baseline.GlobalFilters ?? DEFAULTS.GlobalFilters,
        ApprovalRules: readRules(baseline.ApprovalRules, params?.ApprovalRules),
        ApprovedPatches: baseline.ApprovedPatches ?? DEFAULTS.ApprovedPatches,
        ApprovedPatchesComplianceLevel:
          baseline.ApprovedPatchesComplianceLevel ??
          DEFAULTS.ApprovedPatchesComplianceLevel,
        ApprovedPatchesEnableNonSecurity:
          baseline.ApprovedPatchesEnableNonSecurity ??
          DEFAULTS.ApprovedPatchesEnableNonSecurity,
        RejectedPatches: baseline.RejectedPatches ?? DEFAULTS.RejectedPatches,
        RejectedPatchesAction:
          baseline.RejectedPatchesAction ?? DEFAULTS.RejectedPatchesAction,
        Sources: baseline.Sources ?? DEFAULTS.Sources,
        AvailableSecurityUpdatesComplianceStatus:
          baseline.AvailableSecurityUpdatesComplianceStatus || undefined,
        Tags: await readTags("PatchBaseline", BaselineId),
      };
    },

    // Replace clears the fields that the request leaves out.
    update: async ({ BaselineId }, patch, params) => {
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        const live = await getBaseline(BaselineId);
        const unset = unsetSettings(patch, params, live, [
          "Description",
          "AvailableSecurityUpdatesComplianceStatus",
        ]);
        try {
          await systemsManagerClient().updatePatchBaseline({
            BaselineId,
            ...baselineRequest({ ...params, ...unset }),
            Replace: true,
          });
        } catch (error) {
          throw explainUnsetSettings(
            mapToStandardError(error, { known: knownError(error) }),
            unset,
          );
        }
      }
      if ("Tags" in patch) {
        await writeTags("PatchBaseline", BaselineId, params.Tags ?? {});
      }
    },

    delete: async ({ BaselineId }) => {
      try {
        await systemsManagerClient().deletePatchBaseline({ BaselineId });
      } catch (error) {
        const known = knownError(error);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

export type SystemsManagerPatchBaselineInstance = InstanceType<
  typeof SystemsManagerPatchBaseline
>;

const baselineRequest = (
  params: SystemsManagerPatchBaselineUpdateParams,
): CreatePatchBaselineInput => ({
  Name: params.Name,
  Description: params.Description,
  GlobalFilters: params.GlobalFilters,
  ApprovalRules: params.ApprovalRules,
  ApprovedPatches: params.ApprovedPatches,
  ApprovedPatchesComplianceLevel: params.ApprovedPatchesComplianceLevel,
  ApprovedPatchesEnableNonSecurity: params.ApprovedPatchesEnableNonSecurity,
  RejectedPatches: params.RejectedPatches,
  RejectedPatchesAction: params.RejectedPatchesAction,
  Sources: params.Sources,
  AvailableSecurityUpdatesComplianceStatus:
    params.AvailableSecurityUpdatesComplianceStatus,
});

/**
 * Leaves out the defaults that AWS might add to a rule. Otherwise every deploy
 * would update a rule that doesn't set them.
 */
function readRules(
  rules: GetPatchBaselineOutput["ApprovalRules"],
  wanted: ApprovalRules | undefined,
): ApprovalRules {
  const PatchRules = (rules?.PatchRules ?? []).map((rule, index) => {
    const { ComplianceLevel, EnableNonSecurity, ...rest } = rule;
    const config = wanted?.PatchRules?.[index];
    const added =
      config?.ComplianceLevel === undefined &&
      ComplianceLevel === DEFAULTS.ApprovedPatchesComplianceLevel;
    const addedNonSecurity =
      config?.EnableNonSecurity === undefined && EnableNonSecurity === false;
    return {
      ...rest,
      ...(ComplianceLevel && !added ? { ComplianceLevel } : {}),
      ...(EnableNonSecurity !== undefined && !addedNonSecurity
        ? { EnableNonSecurity }
        : {}),
    };
  });
  return { PatchRules };
}

async function getBaseline(
  BaselineId: string,
): Promise<GetPatchBaselineOutput> {
  const systemsManager = systemsManagerClient();
  try {
    return await systemsManager.getPatchBaseline({ BaselineId });
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError(
        "SystemsManagerPatchBaseline was not found",
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}
