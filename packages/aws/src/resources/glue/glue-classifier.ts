// Checking level: untested
import * as v from "valibot";
import { isUnknownAfterApply, resource } from "@notation/resource";
import type {
  CreateClassifierInput,
  GetClassifierOutput,
  UpdateClassifierInput,
} from "@notation/blueprints-aws-glue";
import { change, readOrMissing, remove } from "src/resources/utils/calls";
import { withLiveMembers } from "src/resources/utils/live-members";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { glueClient } from "./client";
import { createNew, observed } from "./shared";

const values = (
  await optionalPackage(
    "glue",
    () => import("@notation/blueprints-aws-glue/classifier"),
  )
).values;

const FORMATS = [
  "GrokClassifier",
  "XMLClassifier",
  "JsonClassifier",
  "CsvClassifier",
] as const;
type Format = (typeof FORMATS)[number];

const text = v.pipe(v.string(), v.minLength(1));
const symbol = v.pipe(
  v.string(),
  v.regex(/^[^\r\n]$/, "Expected a single character"),
);

const formats = {
  GrokClassifier: v.strictObject({
    /** The name that tables of this format get, such as `shop-logs`. */
    Classification: text,
    /** Such as `%{TIMESTAMP_ISO8601:time} %{GREEDYDATA:message}`. */
    GrokPattern: v.pipe(v.string(), v.minLength(1), v.maxLength(2048)),
    /** Patterns of your own, one per line. An empty text means none. */
    CustomPatterns: v.optional(v.pipe(v.string(), v.maxLength(16_000))),
  }),
  XMLClassifier: v.strictObject({
    Classification: text,
    /** The element that contains a record, such as `order`. */
    RowTag: v.optional(text),
  }),
  JsonClassifier: v.strictObject({
    /** Such as `$.orders[*]`. */
    JsonPath: text,
  }),
  CsvClassifier: v.strictObject({
    Delimiter: v.optional(symbol),
    QuoteSymbol: v.optional(symbol),
    ContainsHeader: v.optional(
      v.picklist(values["CsvClassifier.ContainsHeader"]),
    ),
    /** The names of the columns, in their order. */
    Header: v.optional(v.array(text)),
    DisableValueTrimming: v.optional(v.boolean()),
    AllowSingleColumn: v.optional(v.boolean()),
    CustomDatatypeConfigured: v.optional(v.boolean()),
    CustomDatatypes: v.optional(v.array(text)),
    Serde: v.optional(v.picklist(values["CsvClassifier.Serde"])),
  }),
};

/** Exactly one of the formats. */
export type GlueClassifierUpdateParams = {
  [Name in Format]?: v.InferOutput<(typeof formats)[Name]>;
};

export type GlueClassifierSchema = {
  Key: { Name: string };
  CreateParams: { Name: string } & GlueClassifierUpdateParams;
  UpdateParams: GlueClassifierUpdateParams;
  ReadResult: {};
};

const glueClassifier = resource<GlueClassifierSchema>({
  type: "aws/glue/GlueClassifier",
  provider: "@notation/aws/resources/glue",
  deletes: false,
  requireCreateResult: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;

const glueClassifierSchema = glueClassifier.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[^\x00-\x1f]{1,255}$/,
        "Expected up to 255 characters without control characters",
      ),
    ),
  },
  GrokClassifier: { ...optional, value: formats.GrokClassifier },
  XMLClassifier: { ...optional, value: formats.XMLClassifier },
  JsonClassifier: { ...optional, value: formats.JsonClassifier },
  CsvClassifier: { ...optional, value: formats.CsvClassifier },
} as const);

type LiveClassifier = NonNullable<GetClassifierOutput["Classifier"]>;

const readClassifier = async (Name: string): Promise<LiveClassifier> =>
  (
    await readOrMissing("GlueClassifier", () =>
      glueClient().getClassifier({ Name }),
    )
  ).Classifier;

/** The formats that the config or a live classifier has. */
const formatsOf = (classifier: { [Name in Format]?: unknown }): Format[] =>
  FORMATS.filter((name) => classifier[name] != null);

const ONE_FORMAT = `Set exactly one of ${FORMATS.join(", ")}.`;

/** The live settings that a request can have. */
function settingsOf(live: LiveClassifier, format: Format) {
  const {
    Name: _name,
    CreationTime: _created,
    LastUpdated: _updated,
    Version: _version,
    ...settings
  } = live[format] as Record<string, unknown>;
  return settings;
}

/**
 * Untested. Replacement is disabled. Tells a crawler how to recognise a data
 * format. Create fails when a classifier has the name, and deploy doesn't take
 * it over. Delete succeeds when the classifier is already gone.
 *
 * Follows the blueprint `aws/glue/classifier` at version 1.0.0.
 */
export const GlueClassifier = glueClassifierSchema.defineOperations({
  create: async ({ Name, ...params }) => {
    const [format, other] = formatsOf(params);
    if (!format || other) throw new Error(ONE_FORMAT);
    await createNew(
      `a classifier named ${Name}`,
      () => readClassifier(Name),
      () =>
        glueClient().createClassifier({
          [format]: { ...params[format], Name },
        } as CreateClassifierInput),
    );
  },

  read: async ({ Name }, _context, params) => ({
    Name,
    ...observed<GlueClassifierUpdateParams>(
      FORMATS,
      await readClassifier(Name),
      params,
    ),
  }),

  // It isn't known whether Glue keeps a setting that an update leaves out, so
  // the request also has the live ones.
  update: async ({ Name }, _patch, params, state) => {
    const [format] = formatsOf(params);
    if (!format) throw new Error(ONE_FORMAT);
    const live = await readClassifier(Name);
    if (!live[format]) {
      throw new Error(
        `The classifier ${Name} isn't a ${format} in Glue, so someone made another one with the same name. Delete that one or choose another name, then deploy again.`,
      );
    }
    const settings = withLiveMembers<object>(
      settingsOf(live, format),
      state[format],
      params[format],
    );
    await change(() =>
      glueClient().updateClassifier({
        [format]: { ...settings, Name },
      } as UpdateClassifierInput),
    );
  },

  delete: ({ Name }) => remove(() => glueClient().deleteClassifier({ Name })),

  rejectChange: (previous, desired, { replace }) => {
    if (replace || !desired || isUnknownAfterApply(desired)) return undefined;
    const wanted = formatsOf(desired);
    if (wanted.length !== 1) return ONE_FORMAT;
    const format = wanted[0]!;
    if (!previous[format]) {
      return "Glue can't change the format of a classifier. Declare another classifier with its own ID and name, use it in your crawlers, then remove this one.";
    }
    const removed = removedMember(previous[format], desired[format], format);
    return (
      removed &&
      `Notation can't confirm that Glue removes ${removed} from a classifier. Set it to another value, or declare another classifier with its own ID and name.`
    );
  },
});

export type GlueClassifierInstance = InstanceType<typeof GlueClassifier>;
