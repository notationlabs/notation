// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { isUnknownAfterApply, resource } from "@notation/resource";
import type { DescribeHubOutput } from "@notation/blueprints-aws-securityhub";
import { securityHubClient } from "src/resources/securityhub/client";
import { change, orMissing, removedParam } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { resourceArn } from "src/resources/utils/resource-arn";
import { observedSettings } from "src/resources/utils/settings";
import { tagMap, type Tags } from "src/resources/utils/tags";
import { hubRead, isMissing, keptSetting, readTags, setTags } from "./shared";

const values = (
  await optionalPackage(
    "securityhub",
    () => import("@notation/blueprints-aws-securityhub/hub"),
  )
).values;

const NAME = "SecurityHubHub";

export type SecurityHubHubKey = {
  HubArn: string;
};

export type SecurityHubHubUpdateParams = {
  AutoEnableControls?: boolean;
  ControlFindingGenerator?: (typeof values)["ControlFindingGenerator"][number];
  Tags?: Tags;
};

export type SecurityHubHubCreateParams = SecurityHubHubUpdateParams & {
  EnableDefaultStandards?: boolean;
};

export type SecurityHubHubReadResult = {
  SubscribedAt?: string;
};

export type SecurityHubHubSchema = {
  Key: SecurityHubHubKey;
  CreateParams: SecurityHubHubCreateParams;
  UpdateParams: SecurityHubHubUpdateParams;
  ReadResult: SecurityHubHubReadResult;
};

const securityHubHub = resource<SecurityHubHubSchema>({
  type: "aws/securityhub/SecurityHubHub",
  provider: "@notation/aws/resources/securityhub",
  deletes: "findings, insights, standards and settings",
  untested: true,
  readLagsCreate: true,
});

const securityHubHubItems = {
  /** The ARN of the hub. */
  HubArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * Whether AWS also turns on its default standards when it turns on Security
   * Hub CSPM. It does, unless you set `false`. This only counts for the create.
   */
  EnableDefaultStandards: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
    rejectReplace: () =>
      "EnableDefaultStandards only counts when deploy turns on Security Hub CSPM. Set it back, and add or remove a SecurityHubStandard instead.",
  },
  /** Whether new controls of the standards turn on by themselves. They do, unless you set `false`. */
  AutoEnableControls: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** `SECURITY_CONTROL` makes one finding for a check, `STANDARD_CONTROL` one for each standard. */
  ControlFindingGenerator: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.ControlFindingGenerator),
  },
  /**
   * The tags of the hub.
   *
   * Constraint: up to 50 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** When Security Hub CSPM was turned on. */
  SubscribedAt: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = ["AutoEnableControls", "ControlFindingGenerator"] as const;

type Params = SecurityHubHubUpdateParams;

/**
 * Untested. Replacement is disabled. Turns on Security Hub CSPM for an account
 * in a region. Create fails if it is on already, and deploy doesn't take it
 * over.
 *
 * Follows the blueprint `aws/securityhub/hub` at version 1.0.0.
 */
export const SecurityHubHub = securityHubHub
  .defineSchema(securityHubHubItems)
  .defineOperations({
    create: async (params, context) => {
      const HubArn = createdKey(context) ?? (await enableHub(params));
      await finishCreate(NAME, HubArn, context, async () => {
        // The call that turns on Security Hub CSPM doesn't take this one.
        if (params.AutoEnableControls === undefined) return;
        await change(() =>
          securityHubClient().updateSecurityHubConfiguration({
            AutoEnableControls: params.AutoEnableControls,
          }),
        );
      });
      return { HubArn };
    },

    read: async (key, _context, params) => {
      checkCreated(NAME, key.HubArn);
      const live = await describeHub(key.HubArn);
      return {
        ...key,
        ...observedSettings<Params>(KEPT, live as Params, params),
        Tags: await readTags(NAME, key.HubArn),
        SubscribedAt: live.SubscribedAt,
      };
    },

    update: async ({ HubArn }, patch, params) => {
      await checkOwnHub(HubArn);
      if (KEPT.some((name) => name in patch)) {
        const removed = KEPT.find(
          (name) => name in patch && params[name] === undefined,
        );
        if (removed) throw new Error(keptSetting("hub", removed));
        // AWS doesn't say what an update does to a setting that it leaves out.
        const live = (await describeHub(HubArn)) as Params;
        await change(() =>
          securityHubClient().updateSecurityHubConfiguration({
            AutoEnableControls:
              params.AutoEnableControls ?? live.AutoEnableControls,
            ControlFindingGenerator:
              params.ControlFindingGenerator ?? live.ControlFindingGenerator,
          }),
        );
      }
      if ("Tags" in patch) await setTags(NAME, HubArn, params.Tags);
    },

    delete: async ({ HubArn }) => {
      await checkOwnHub(HubArn);
      try {
        await securityHubClient().disableSecurityHub({});
      } catch (error) {
        if (!isMissing(error)) throw mapToStandardError(error);
      }
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would turn off Security Hub CSPM, and delete its findings, insights, standards and settings.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedParam(previous, desired, KEPT);
      return removed && keptSetting("hub", removed);
    },
  });

export type SecurityHubHubInstance = InstanceType<typeof SecurityHubHub>;

/** The ARN that the Service Authorization Reference lists for a hub. */
const ownHubArn = () =>
  resourceArn("arn:{partition}:securityhub:{region}:{account}:hub/default", {});

/**
 * Throws if the hub is in another account or region than this run. The calls
 * that change a hub don't say which one they mean.
 */
async function checkOwnHub(HubArn: string): Promise<void> {
  const own = await ownHubArn();
  if (own === HubArn) return;
  throw new Error(
    `Refusing to change the hub ${HubArn}, because this run can only change ${own}.`,
  );
}

const describeHub = (HubArn?: string): Promise<DescribeHubOutput> =>
  hubRead(NAME, () => securityHubClient().describeHub({ HubArn }));

const takeoverRefusal = (cause?: unknown) =>
  new Error(
    "Refusing to take over Security Hub CSPM, which is already on in this region of the account. An interrupted deploy can have turned it on. If you don't need its findings and settings, turn it off and deploy again. Otherwise, manage it where it was turned on.",
    { cause },
  );

async function enableHub(params: SecurityHubHubCreateParams): Promise<string> {
  const HubArn = await ownHubArn();
  if (await existingHub()) throw takeoverRefusal();
  try {
    await securityHubClient().enableSecurityHub({
      EnableDefaultStandards: params.EnableDefaultStandards,
      ControlFindingGenerator: params.ControlFindingGenerator,
      Tags: tagMap(params.Tags),
    });
  } catch (error) {
    const known = matchError(error);
    if (known?.code === "ResourceConflictException") {
      throw takeoverRefusal(error);
    }
    throw mapToStandardCreateError(error, { known });
  }
  return HubArn;
}

/**
 * Looks for a hub before the create. AWS can answer with
 * InvalidAccessException while Security Hub CSPM is off, so that answer doesn't
 * stop the create. AWS itself refuses to turn it on twice.
 */
async function existingHub(): Promise<DescribeHubOutput | undefined> {
  try {
    return await orMissing(describeHub());
  } catch (error) {
    if (matchError(error)?.code === "InvalidAccessException") return undefined;
    throw error;
  }
}
