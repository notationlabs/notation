import * as v from "valibot";
import {
  values,
  type FlagRulesConditionsLogicalOperator,
  type FlagRulesConditionsOperator,
} from "@notation/blueprints-cloudflare/flagship/flag";
import { jsonSchema, type Json } from "src/json";

type Scalar = string | number | boolean;

type ListOperator = "in" | "not_in";
type OrderingOperator =
  | "greater_than"
  | "less_than"
  | "greater_than_or_equals"
  | "less_than_or_equals";
type OtherOperator = Exclude<
  FlagRulesConditionsOperator,
  ListOperator | OrderingOperator
>;

/** Compares an attribute of the evaluation context with a value. */
export type FlagComparison = {
  /**
   * The attribute, at most 64 characters. A path with dots, such as
   * `user.plan`, reads a nested attribute.
   */
  attribute: string;
} & (
  | {
      operator: ListOperator;
      value: Scalar[];
      /** `false` ignores the case of strings. The default is `true`. */
      case_sensitive?: boolean;
    }
  | {
      operator: OrderingOperator;
      /**
       * A number, or an ISO 8601 date with its time, such as
       * `2026-01-31T09:00:00Z`. Cloudflare accepts other strings, but one such
       * as `abc` never matches.
       */
      value: number | string;
      case_sensitive?: true;
    }
  | {
      operator: OtherOperator;
      /** A string can be at most 256 characters. */
      value: Scalar;
      /** `false` ignores the case of strings. The default is `true`. */
      case_sensitive?: boolean;
    }
);

/** Joins conditions. Groups can be nested five deep. */
export type FlagConditionGroup = {
  logical_operator: FlagRulesConditionsLogicalOperator;
  clauses: FlagCondition[];
};

export type FlagCondition = FlagComparison | FlagConditionGroup;

export type FlagRule = {
  /** The rule with the lowest priority that matches decides. At least 1. */
  priority: number;
  /** The conditions, which must all match. An empty list always matches. */
  conditions: FlagCondition[];
  /** The name of the variation that the rule serves. */
  serve_variation: string;
  /** Serves the variation to only a part of the contexts that match. */
  rollout?: {
    /**
     * From 0 to 100, with at most two decimals. To split contexts over several
     * rules, give each rule the sum of the shares up to and including its own.
     */
    percentage: number;
    /**
     * The attribute that decides which part a context is in. The default is
     * `targetingKey`.
     */
    attribute?: string;
  };
};

/** The values that a flag can serve, by name. All have the same type. */
export type FlagVariations =
  | Record<string, boolean>
  | Record<string, string>
  | Record<string, number>
  | Record<string, readonly Json[] | { readonly [key: string]: Json }>;

export type FlagMetadata = Record<string, Scalar>;

const listOperators: ListOperator[] = ["in", "not_in"];
const orderingOperators: OrderingOperator[] = [
  "greater_than",
  "less_than",
  "greater_than_or_equals",
  "less_than_or_equals",
];
const otherOperators = values["rules[].conditions[].operator"].filter(
  (operator): operator is OtherOperator =>
    ![...listOperators, ...orderingOperators].includes(operator as never),
);

const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

const finite = v.pipe(v.number(), v.finite("It must be a finite number."));

const attribute = v.pipe(
  v.string(),
  v.nonEmpty("An attribute can't be empty."),
  // Cloudflare counts an emoji such as 😀, whose `length` is 2, as one.
  v.check(
    (name) => [...name].length <= 64,
    "An attribute can be at most 64 characters.",
  ),
  // Cloudflare removes the whitespace, so a read would differ from the config.
  v.check(
    (name) => name === name.trim(),
    "An attribute can't start or end with whitespace, because Cloudflare removes it.",
  ),
);

// A string's `length`, which is also what Cloudflare counts here.
const text = v.pipe(
  v.string(),
  v.maxLength(256, "A string to compare with can be at most 256 characters."),
);

// `exactOptional` refuses a property that is set to `undefined`. State is JSON,
// which drops such a property, so each deploy would see a change.
const comparison = v.variant(
  "operator",
  [
    v.strictObject({
      attribute,
      operator: v.picklist(listOperators),
      value: v.pipe(
        v.array(v.union([v.string(), finite, v.boolean()])),
        v.nonEmpty("The list to compare with needs at least one value."),
      ),
      case_sensitive: v.exactOptional(v.boolean()),
    }),
    v.strictObject({
      attribute,
      operator: v.picklist(orderingOperators),
      value: v.union(
        [finite, text],
        "This operator compares numbers and dates. Use a number, or a date such as 2026-01-31T09:00:00Z.",
      ),
      case_sensitive: v.exactOptional(
        v.literal(true, "This operator can't have case_sensitive: false."),
      ),
    }),
    v.strictObject({
      attribute,
      operator: v.picklist(otherOperators),
      value: v.union([text, finite, v.boolean()]),
      case_sensitive: v.exactOptional(v.boolean()),
    }),
  ],
  `A condition needs an operator, which is one of ${values["rules[].conditions[].operator"].join(", ")}, or a logical_operator with clauses.`,
);

const isGroup = (condition: unknown): condition is FlagConditionGroup =>
  typeof condition === "object" &&
  condition !== null &&
  "logical_operator" in condition;

// Chooses the schema by hand, because the error of a union wouldn't say what is
// wrong with the condition.
const condition: v.GenericSchema<FlagCondition> = v.lazy((input) =>
  isGroup(input) ? group : comparison,
);

const group: v.GenericSchema<FlagConditionGroup> = v.strictObject({
  logical_operator: v.picklist(values["rules[].conditions[].logical_operator"]),
  clauses: v.pipe(
    v.array(condition),
    v.nonEmpty("A group needs at least one clause."),
  ),
});

const groupDepth = (condition: FlagCondition): number =>
  isGroup(condition) ? 1 + Math.max(...condition.clauses.map(groupDepth)) : 0;

const rule = v.strictObject({
  priority: v.pipe(
    v.number(),
    v.safeInteger("A priority must be a whole number."),
    v.minValue(1, "A priority must be at least 1."),
  ),
  conditions: v.array(
    v.pipe(
      condition,
      v.check(
        (condition) => groupDepth(condition) <= 5,
        "Groups of conditions can be nested at most five deep.",
      ),
    ),
  ),
  serve_variation: v.string(),
  rollout: v.exactOptional(
    v.strictObject({
      percentage: v.pipe(
        v.number(),
        v.minValue(0, "A percentage must be from 0 to 100."),
        v.maxValue(100, "A percentage must be from 0 to 100."),
        // Cloudflare also accepts the rounding error of a calculation, such as
        // `0.07 * 100`, which is 7.000000000000001.
        v.check(
          (percentage) =>
            Math.abs(percentage - Number(percentage.toFixed(2))) < 1e-9,
          "A percentage can have at most two decimals.",
        ),
      ),
      attribute: v.exactOptional(
        v.pipe(
          attribute,
          v.check(
            (path) => path.split(".").length <= 5,
            "The attribute of a rollout can have at most five parts between dots. With a longer path, Cloudflare picks the contexts at random for each evaluation.",
          ),
        ),
      ),
    }),
  ),
});

const priorities = (rules: FlagRule[], hasConditions: boolean) =>
  rules
    .filter(({ conditions }) => conditions.length > 0 === hasConditions)
    .map(({ priority }) => priority);

export const rulesSchema: v.GenericSchema<FlagRule[]> = v.pipe(
  v.array(rule),
  v.check(
    (rules) =>
      new Set(rules.map(({ priority }) => priority)).size === rules.length,
    "Two rules of a flag can't have the same priority.",
  ),
  v.check(
    (rules) =>
      Math.max(...priorities(rules, true)) <
      Math.min(...priorities(rules, false)),
    "A rule without conditions needs a higher priority number than each rule with conditions, because it matches every context.",
  ),
);

/** Returns the rules with the member that Cloudflare adds to each comparison. */
export const storedRules = (rules: FlagRule[]): FlagRule[] =>
  rules.map((rule) => ({
    ...rule,
    conditions: rule.conditions.map(storedCondition),
  }));

const storedCondition = (condition: FlagCondition): FlagCondition =>
  isGroup(condition)
    ? { ...condition, clauses: condition.clauses.map(storedCondition) }
    : { case_sensitive: true, ...condition };

const jsonValidator = jsonSchema()["~standard"];

/** Returns what is wrong with the value of a variation, or `undefined`. */
function invalidVariation(value: unknown): string | undefined {
  if (value === null) return "can't be null";
  // `jsonSchema` validates synchronously.
  const { issues } = jsonValidator.validate(value) as {
    issues?: { message: string }[];
  };
  if (issues) return `isn't valid. ${issues[0]!.message}`;
  if (bytesOf(value) > 10_240) return "is more than 10,240 bytes as JSON";
  return undefined;
}

const variationType = (value: unknown) =>
  typeof value === "object" ? "json" : typeof value;

// These two schemas check the entries by hand, because valibot's `record` leaves
// out keys such as `__proto__` and `constructor`, without an error.
const entriesOf = <T extends FlagVariations | FlagMetadata>(message: string) =>
  v.custom<T>(
    (input) =>
      typeof input === "object" && input !== null && !Array.isArray(input),
    message,
  );

export const variationsSchema: v.GenericSchema<FlagVariations> = v.pipe(
  entriesOf<FlagVariations>("Variations must be an object of values by name."),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const variations = Object.entries(dataset.value);
    if (variations.length === 0) {
      addIssue({ message: "A flag needs at least one variation." });
    }
    for (const [name, value] of variations) {
      // Cloudflare drops a variation named `__proto__`.
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || name === "__proto__") {
        addIssue({
          message: `The variation name ${JSON.stringify(name)} isn't valid. A name must be 1 to 64 letters, digits, hyphens and underscores, and not __proto__.`,
        });
      }
      const invalid = invalidVariation(value);
      if (invalid) addIssue({ message: `The variation ${name} ${invalid}.` });
    }
    if (new Set(variations.map(([, value]) => variationType(value))).size > 1) {
      addIssue({
        message:
          "The variations of a flag must have the same type: boolean, string, number, or JSON objects and arrays.",
      });
    }
  }),
);

const RESERVED_METADATA_KEYS = ["__proto__", "constructor", "prototype"];

const metadataValue = v.union([v.string(), finite, v.boolean()]);

export const metadataSchema: v.GenericSchema<FlagMetadata> = v.pipe(
  entriesOf<FlagMetadata>("Metadata must be an object of values by key."),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const metadata = Object.entries(dataset.value);
    if (metadata.length > 32) {
      addIssue({ message: "Metadata can have at most 32 entries." });
    }
    for (const [key, value] of metadata) {
      if (key === "" || [...key].length > 64) {
        addIssue({ message: "A metadata key must be 1 to 64 characters." });
      }
      if (RESERVED_METADATA_KEYS.includes(key)) {
        addIssue({ message: `Cloudflare refuses the metadata key ${key}.` });
      }
      if (!v.is(metadataValue, value)) {
        addIssue({
          message: `The metadata value ${key} must be a string, a finite number or a boolean.`,
        });
      }
    }
    if (bytesOf(dataset.value) > 2048) {
      addIssue({ message: "Metadata can be at most 2,048 bytes as JSON." });
    }
  }),
);
