// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import type {
  CreateFilterInput,
  GetFilterOutput,
  UpdateFilterInput,
} from "@notation/blueprints-aws-guardduty";
import { guardDutyClient } from "src/resources/guardduty/client";
import { change, removedParam } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { inConfigForm } from "src/resources/utils/same-form";
import { observedSettings } from "src/resources/utils/settings";
import { tagMap, tagsOfMap, type Tags } from "src/resources/utils/tags";
import { filterArn, filterExists, ifPresent, setTags } from "./shared";

const values = (
  await optionalPackage(
    "guardduty",
    () => import("@notation/blueprints-aws-guardduty/filter"),
  )
).values;

const NAME = "GuardDutyFilter";

const texts = v.optional(
  v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(50)),
);
const patterns = v.optional(
  v.pipe(
    v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(512))),
    v.minLength(1),
    v.maxLength(5),
  ),
);
const limit = v.optional(v.pipe(v.number(), v.integer()));

const findingCriteriaValue = v.strictObject({
  /** The conditions, by the field of the finding, such as `severity`. */
  Criterion: v.record(
    v.string(),
    v.strictObject({
      Equals: texts,
      NotEquals: texts,
      GreaterThan: limit,
      GreaterThanOrEqual: limit,
      LessThan: limit,
      LessThanOrEqual: limit,
      Matches: patterns,
      NotMatches: patterns,
    }),
  ),
});

type FindingCriteria = v.InferOutput<typeof findingCriteriaValue>;
type Condition = FindingCriteria["Criterion"][string];

export type GuardDutyFilterKey = {
  DetectorId: string;
  Name: string;
};

export type GuardDutyFilterUpdateParams = {
  Description?: string;
  Action: (typeof values)["Action"][number];
  Rank?: number;
  FindingCriteria: FindingCriteria;
  Tags?: Tags;
};

export type GuardDutyFilterCreateParams = GuardDutyFilterKey &
  GuardDutyFilterUpdateParams;

export type GuardDutyFilterReadResult = {};

export type GuardDutyFilterSchema = {
  Key: GuardDutyFilterKey;
  CreateParams: GuardDutyFilterCreateParams;
  UpdateParams: GuardDutyFilterUpdateParams;
  ReadResult: GuardDutyFilterReadResult;
};

const guardDutyFilter = resource<GuardDutyFilterSchema>({
  type: "aws/guardduty/GuardDutyFilter",
  provider: "@notation/aws/resources/guardduty",
  deletes: false,
  requireCreateResult: true,
  untested: true,
});

const guardDutyFilterItems = {
  /** The detector whose findings the filter looks at. */
  DetectorId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(300)),
  },
  /**
   * The name of the filter.
   *
   * Constraint: 3 to 64 letters, digits, `.`, `_` and `-`
   */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w.-]{3,64}$/,
        "Expected 3 to 64 letters, digits, periods, underscores and hyphens",
      ),
    ),
  },
  /**
   * What the filter is for.
   *
   * Constraint: 0 to 512 characters
   */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(512)),
  },
  /** `ARCHIVE` hides the findings that match. `NOOP` only saves the filter. */
  Action: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.Action),
  },
  /**
   * The place of the filter in the order in which GuardDuty applies them.
   *
   * Constraint: 1 to 100
   */
  Rank: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
  },
  /** Which findings match. */
  FindingCriteria: {
    propertyType: "param",
    presence: "required",
    value: findingCriteriaValue,
  },
  /**
   * The tags of the filter.
   *
   * Constraint: up to 200 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = ["Description", "Rank"] as const;

const kept = (name: string) =>
  `AWS doesn't document how an update removes ${name} from a filter. Set the value that you want instead${name === "Description" ? ', such as ""' : ""}.`;

type Params = GuardDutyFilterUpdateParams;

/**
 * Untested. Replacement is disabled. Saves which findings of GuardDuty to look
 * at, or hides them. Deploy reads the filter before it creates it, and refuses
 * one that exists. AWS doesn't document what happens if someone else creates it
 * between the read and the create.
 *
 * Follows the blueprint `aws/guardduty/filter` at version 1.0.0.
 */
export const GuardDutyFilter = guardDutyFilter
  .defineSchema(guardDutyFilterItems)
  .defineOperations({
    create: async (params) => {
      if (await findFilter(params)) {
        throw new Error(
          `Refusing to take over an existing ${NAME} named ${params.Name}. An interrupted deploy can have made it. If it is yours, delete it and deploy again. Otherwise, choose another name.`,
        );
      }
      const request: CreateFilterInput = {
        DetectorId: params.DetectorId,
        Name: params.Name,
        Description: params.Description,
        Action: params.Action,
        Rank: params.Rank,
        FindingCriteria: params.FindingCriteria,
        Tags: tagMap(params.Tags),
      };
      try {
        await guardDutyClient().createFilter(request);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async (key, _context, params) => {
      const live = await readFilter(key);
      return {
        DetectorId: key.DetectorId,
        Name: key.Name,
        ...observedSettings<Params>(KEPT, live as Params, params),
        Action: live.Action as Params["Action"],
        FindingCriteria: observedCriteria(live, params),
        Tags: tagsOfMap(live.Tags),
      };
    },

    update: async (key, patch, params) => {
      const live = await readFilter(key);
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        const removed = KEPT.find(
          (name) => name in patch && params[name] === undefined,
        );
        if (removed) throw new Error(kept(removed));
        const request: UpdateFilterInput = {
          DetectorId: key.DetectorId,
          FilterName: key.Name,
          // AWS doesn't say what an update does to a setting that it leaves out.
          Description: params.Description ?? live.Description,
          Action: params.Action,
          Rank: params.Rank ?? live.Rank,
          FindingCriteria: params.FindingCriteria,
        };
        await change(() => guardDutyClient().updateFilter(request));
      }
      if ("Tags" in patch) {
        await setTags(
          await filterArn(key.DetectorId, key.Name),
          live.Tags,
          params.Tags ?? {},
        );
      }
    },

    delete: async ({ DetectorId, Name }) => {
      await ifPresent(
        () => guardDutyClient().deleteFilter({ DetectorId, FilterName: Name }),
        () => filterExists(DetectorId, Name),
      );
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would show new findings that it should hide.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedParam(previous, desired, KEPT);
      return removed && kept(removed);
    },
  });

export type GuardDutyFilterInstance = InstanceType<typeof GuardDutyFilter>;

const findFilter = ({ DetectorId, Name }: GuardDutyFilterKey) =>
  ifPresent(
    () => guardDutyClient().getFilter({ DetectorId, FilterName: Name }),
    () => filterExists(DetectorId, Name),
  );

async function readFilter(key: GuardDutyFilterKey): Promise<GetFilterOutput> {
  const filter = await findFilter(key);
  if (!filter) throw new ResourceNotFoundError(`${NAME} was not found`);
  return filter;
}

/** The older names of the conditions, which GuardDuty can return as well. */
const OLD_NAMES = {
  Eq: "Equals",
  Neq: "NotEquals",
  Gt: "GreaterThan",
  Gte: "GreaterThanOrEqual",
  Lt: "LessThan",
  Lte: "LessThanOrEqual",
} as const;

const isSet = (value: unknown) =>
  value !== undefined &&
  value !== null &&
  !(Array.isArray(value) && value.length === 0);

/**
 * Returns the live conditions with the current names. AWS says that the two
 * conditions with patterns are only available in the calls that write, so if a
 * read leaves one out, this returns that of the config.
 */
function observedCriteria(
  live: GetFilterOutput,
  params: Params | undefined,
): FindingCriteria {
  const wanted = params?.FindingCriteria.Criterion ?? {};
  const Criterion: Record<string, Condition> = {};
  for (const [field, condition] of Object.entries(
    live.FindingCriteria?.Criterion ?? {},
  )) {
    const members: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(condition)) {
      if (!isSet(value)) continue;
      const current = OLD_NAMES[name as keyof typeof OLD_NAMES] ?? name;
      if (current === name || members[current] === undefined) {
        members[current] = value;
      }
    }
    for (const name of ["Matches", "NotMatches"] as const) {
      members[name] ??= wanted[field]?.[name];
    }
    Criterion[field] = members;
  }
  const criteria = { Criterion };
  return inConfigForm(params?.FindingCriteria, criteria) ?? criteria;
}
