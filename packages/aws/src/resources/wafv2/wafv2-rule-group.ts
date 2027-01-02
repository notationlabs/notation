// Checking level: untested
import * as v from "valibot";
import { resource, ResourceCreationUnknownError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetRuleGroupOutput } from "@notation/blueprints-aws-wafv2";
import { tagsValue } from "src/resources/tags";
import { change, readOrMissing } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { tagList, type Tags } from "src/resources/utils/tags";
import { wafv2Client } from "./client";
import {
  credentialReason,
  customResponseBodiesValue,
  deleteUnused,
  descriptionValue,
  nameTaken,
  readSharedSettings,
  readTags,
  sharedSettings,
  wafName,
  writeTags,
  type SharedSettings,
} from "./shared";
import { rulesValue, visibilityConfigValue } from "./web-acl-rules";

const NAME = "WAFV2RuleGroup";

const values = (
  await optionalPackage(
    "wafv2",
    () => import("@notation/blueprints-aws-wafv2/rule-group"),
  )
).values;

type Scope = (typeof values)["Scope"][number];

export type WAFV2RuleGroupKey = { Id: string; Name: string; Scope: Scope };

export type WAFV2RuleGroupUpdateParams = SharedSettings & { Tags?: Tags };

export type WAFV2RuleGroupCreateParams = {
  Name: string;
  Scope: Scope;
  Capacity: number;
} & WAFV2RuleGroupUpdateParams;

export type WAFV2RuleGroupSchema = {
  Key: WAFV2RuleGroupKey;
  CreateParams: WAFV2RuleGroupCreateParams;
  UpdateParams: WAFV2RuleGroupUpdateParams;
  ReadResult: { ARN: string; LabelNamespace?: string };
};

const wafv2RuleGroup = resource<WAFV2RuleGroupSchema>({
  type: "aws/wafv2/WAFV2RuleGroup",
  provider: "@notation/aws/resources/wafv2",
  // It holds only settings, and AWS WAF deletes it only while nothing uses it.
  deletes: false,
  untested: true,
  readLagsCreate: true,
});

const wafv2RuleGroupSchema = wafv2RuleGroup.defineSchema({
  Id: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: wafName,
  },
  /**
   * `CLOUDFRONT` is for the web ACLs of distributions, and needs the region
   * `us-east-1`. `REGIONAL` is for the web ACLs of one region.
   */
  Scope: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.picklist(values.Scope),
  },
  /**
   * The capacity units that the rules may need, now and after each change. A
   * web ACL that uses the group is charged for all of them.
   */
  Capacity: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(5_000, "Expected at most 5,000 capacity units"),
    ),
  },
  /** A web ACL refers to the group by its ARN. */
  ARN: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** What AWS WAF puts before each label that a rule of the group adds. */
  LabelNamespace: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  Rules: {
    propertyType: "param",
    presence: "optional",
    value: rulesValue,
    default: [],
  },
  /** The metrics and the samples of requests that AWS WAF keeps. */
  VisibilityConfig: {
    propertyType: "param",
    presence: "required",
    value: visibilityConfigValue,
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: descriptionValue,
    default: "",
  },
  /** Bodies that a `CustomResponse` refers to, by key. */
  CustomResponseBodies: {
    propertyType: "param",
    presence: "optional",
    value: customResponseBodiesValue,
    default: {},
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * Untested. Replacement is disabled. Rules that several web ACLs can use.
 * Create fails when a rule group has the name, and deploy doesn't take it over.
 * Delete fails while a web ACL uses it.
 *
 * An update keeps the settings that the resource doesn't manage.
 *
 * Follows the blueprint `aws/wafv2/rule-group` at version 1.0.0.
 */
export const WAFV2RuleGroup = refuseCredentials(
  wafv2RuleGroupSchema.defineOperations({
    create: async (params) => {
      const waf = wafv2Client();
      let Id: string | undefined;
      try {
        const { Summary } = await waf.createRuleGroup({
          Name: params.Name,
          Scope: params.Scope,
          Capacity: params.Capacity,
          ...sharedSettings(params),
          Tags: tagList(params.Tags, "Key", "Value"),
        });
        Id = Summary?.Id;
      } catch (error) {
        const known = matchError(error, waf.createRuleGroup);
        if (known?.kind === "already exists") {
          throw new Error(nameTaken("rule group", params.Name), {
            cause: error,
          });
        }
        throw mapToStandardCreateError(error, { known });
      }
      if (!Id) {
        throw new ResourceCreationUnknownError(
          "Create did not return Id. Check AWS WAF before retrying.",
        );
      }
      return { Id };
    },

    // The capacity can't change, so a read doesn't return it.
    read: async (key, _context, params) => {
      const { RuleGroup } = await getRuleGroup(key);
      return {
        ...key,
        ARN: RuleGroup.ARN,
        LabelNamespace: RuleGroup.LabelNamespace,
        ...readSharedSettings(RuleGroup, params),
        Tags: await readTags(NAME, RuleGroup.ARN),
      };
    },

    update: async (key, patch, params) => {
      const { RuleGroup, LockToken } = await getRuleGroup(key);
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        await change(() =>
          wafv2Client().updateRuleGroup({
            Id: key.Id,
            Name: key.Name,
            Scope: key.Scope,
            // AWS WAF refuses the token if someone made a change after the
            // read. The next attempt then starts with another read.
            LockToken,
            ...sharedSettings(params),
            // AWS WAF removes what an update leaves out.
            MonetizationConfig: RuleGroup.MonetizationConfig,
          }),
        );
      }
      if ("Tags" in patch) {
        await writeTags(NAME, RuleGroup.ARN, params.Tags ?? {});
      }
    },

    delete: (key, _state, context) =>
      deleteUnused(
        {
          what: "the rule group",
          refusal: `Something still uses the rule group ${key.Name}. Remove it from the rules of each web ACL, also in the accounts that you share it with, then try again.`,
        },
        context,
        async () => {
          const { LockToken } = await getRuleGroup(key);
          await wafv2Client().deleteRuleGroup({
            Id: key.Id,
            Name: key.Name,
            Scope: key.Scope,
            LockToken,
          });
        },
      ),
  }),
  { reason: credentialReason("rule group") },
);

export type WAFV2RuleGroupInstance = InstanceType<typeof WAFV2RuleGroup>;

const getRuleGroup = ({
  Id,
  Name,
  Scope,
}: WAFV2RuleGroupKey): Promise<GetRuleGroupOutput> =>
  readOrMissing(NAME, () => wafv2Client().getRuleGroup({ Id, Name, Scope }));
