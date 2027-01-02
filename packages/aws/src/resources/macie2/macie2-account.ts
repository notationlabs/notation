// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import type { GetMacieSessionOutput } from "@notation/blueprints-aws-macie2";
import { region } from "src/resources/config";
import { macie2Client } from "src/resources/macie2/client";
import { change, orMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { keepContext, waiting } from "src/resources/utils/wait";

const NAME = "Macie2Account";

export type Macie2AccountKey = { Region: string };

export type Macie2AccountUpdateParams = {
  FindingPublishingFrequency?: "FIFTEEN_MINUTES" | "ONE_HOUR" | "SIX_HOURS";
  Status?: "ENABLED" | "PAUSED";
  CancelJobs?: boolean;
};

export type Macie2AccountSchema = {
  Key: Macie2AccountKey;
  CreateParams: Macie2AccountUpdateParams;
  UpdateParams: Macie2AccountUpdateParams;
  ReadResult: { ServiceRole?: string };
};

const macie2Account = resource<Macie2AccountSchema>({
  type: "aws/macie2/Macie2Account",
  provider: "@notation/aws/resources/macie2",
  deletes: "Macie findings, jobs and settings of the region",
  untested: true,
  readLagsCreate: true,
});

const macie2AccountSchema = macie2Account.defineSchema({
  /** The region. Macie has one session for each region of an account. */
  Region: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** How often Macie publishes updates to policy findings. */
  FindingPublishingFrequency: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["FIFTEEN_MINUTES", "ONE_HOUR", "SIX_HOURS"]),
  },
  /**
   * Whether Macie works. `PAUSED` also cancels all jobs, so it needs
   * `CancelJobs`. Without `Status`, deploy leaves it as it is.
   */
  Status: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["ENABLED", "PAUSED"]),
  },
  /** Confirms that `PAUSED` may cancel all jobs, which can't start again. */
  CancelJobs: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The role that Macie uses. */
  ServiceRole: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. Turns on Amazon Macie for the account in
 * a region. Create fails when Macie is on, and deploy doesn't take it over.
 * Delete turns Macie off, which deletes its findings, jobs and settings.
 *
 * Follows the blueprint `aws/macie2/account` at version 1.0.0.
 */
export const Macie2Account = macie2AccountSchema.defineOperations({
  create: (params, context) =>
    keepContext(context, async () => {
      const Region = region();
      const wanted = params.Status ?? "ENABLED";
      if (!createdKey(context)) {
        const problem = pauseProblem(params);
        if (problem) throw new Error(problem);
        if (await orMissing(readSession())) throw taken(Region);
        try {
          await macie2Client().enableMacie({
            findingPublishingFrequency: params.FindingPublishingFrequency,
            status: wanted,
          });
        } catch (error) {
          const known = matchError(error);
          if (known?.code === "ConflictException") throw taken(Region, error);
          throw mapToStandardCreateError(error, { known });
        }
      }
      await finishCreate(NAME, Region, context, async (created) => {
        const session = await orMissing(readSession());
        if (session?.status === wanted) return;
        throw waiting("Macie to start", created);
      });
      return { Region };
    }),

  read: async ({ Region }, _context, params) => {
    checkCreated(NAME, Region);
    const live = await readSession();
    return {
      Region,
      ...(params?.FindingPublishingFrequency && {
        FindingPublishingFrequency: live.findingPublishingFrequency,
      }),
      ...(params?.Status && { Status: live.status }),
      ServiceRole: live.serviceRole,
    };
  },

  update: async (_key, patch, params) => {
    const problem = pauseProblem(params);
    if (problem) throw new Error(problem);
    if (!("Status" in patch || "FindingPublishingFrequency" in patch)) return;
    const live = await readSession();
    // AWS doesn't say what an update does to a setting that it leaves out.
    await change(() =>
      macie2Client().updateMacieSession({
        status: params.Status ?? live.status,
        findingPublishingFrequency:
          params.FindingPublishingFrequency ??
          ("FindingPublishingFrequency" in patch
            ? "FIFTEEN_MINUTES"
            : live.findingPublishingFrequency),
      }),
    );
  },

  delete: async () => {
    if (!(await orMissing(readSession()))) return;
    try {
      await macie2Client().disableMacie({});
    } catch (error) {
      const known = matchError(error);
      if (known?.kind === "not found") return;
      if (known?.kind === "refused") {
        throw new ResourceDeletionRefusedError(
          `${(error as Error).message} An administrator has to remove its member accounts first, and a member has to leave its administrator.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: (_previous, desired, { replace }) => {
    if (replace) {
      return `Replacing this ${NAME} would delete the findings, jobs and settings of Macie.`;
    }
    return desired && !isUnknownAfterApply(desired)
      ? pauseProblem(desired)
      : undefined;
  },
});

export type Macie2AccountInstance = InstanceType<typeof Macie2Account>;

const taken = (Region: string, cause?: unknown) =>
  new Error(
    `Refusing to take over Amazon Macie, which is already on in ${Region}. An interrupted deploy can have turned it on. If nobody needs its findings, jobs and settings, turn it off in Macie and deploy again.`,
    { cause },
  );

const pauseProblem = ({ Status, CancelJobs }: Macie2AccountUpdateParams) =>
  Status === "PAUSED" && CancelJobs !== true
    ? "To pause Macie cancels all its jobs, and a cancelled job can't start again. Set CancelJobs to true if you want that."
    : undefined;

async function readSession(): Promise<GetMacieSessionOutput> {
  let session: GetMacieSessionOutput | undefined;
  try {
    session = await macie2Client().getMacieSession({});
  } catch (error) {
    const known = matchError(error);
    if (known?.kind !== "not found" && !isOff(error)) {
      throw mapToStandardError(error, { known });
    }
  }
  if (!session?.status)
    throw new ResourceNotFoundError(`${NAME} was not found`);
  return session;
}

/**
 * Macie answers a read with status 403 when it is off, and also when the caller
 * lacks the permission. Only IAM's message says that someone isn't authorized.
 */
const isOff = (error: unknown): boolean =>
  matchError(error)?.code === "AccessDeniedException" &&
  !/not authorized|explicit deny/i.test((error as Error).message);
