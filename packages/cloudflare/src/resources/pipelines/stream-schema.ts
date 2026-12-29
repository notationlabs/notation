import * as v from "valibot";
import {
  values,
  type StreamSchemaFieldsType,
  type StreamSchemaFieldsUnit,
} from "@notation/blueprints-cloudflare/pipelines/stream";

type ScalarType = Exclude<
  StreamSchemaFieldsType,
  "timestamp" | "struct" | "list"
>;

/** The type of a column, of a field of a struct, or of the entries of a list. */
export type StreamValue = {
  /** Whether an event must have the field. */
  required?: boolean;
} & (
  | { type: ScalarType }
  | {
      type: "timestamp";
      /** The unit of a timestamp that an event has as a number. */
      unit?: StreamSchemaFieldsUnit;
    }
  | { type: "struct"; fields: StreamField[] }
  | {
      type: "list";
      /** The type of the list's entries. */
      items: StreamValue;
    }
);

export type StreamField = { name: string } & StreamValue;

export type StreamSchema = {
  /** The columns, which have different names. */
  fields: StreamField[];
};

const scalarTypes = values["schema.fields[].type"].filter(
  (type): type is ScalarType =>
    type !== "timestamp" && type !== "struct" && type !== "list",
);

// `exactOptional` refuses a property that is set to `undefined`. State is JSON,
// which drops such a property, so each deploy would see a changed schema and
// plan a replace.
const required = { required: v.exactOptional(v.boolean()) };

// The objects are strict, because Cloudflare accepts a property that it doesn't
// know, such as a misspelled `required`. They leave out `sql_name`, which has no
// effect on events or on a pipeline's output, and `metadata_key` and `inferred`,
// whose effect isn't known.
const valueSchema = <T extends v.ObjectEntries>(entries: T) =>
  v.variant("type", [
    v.strictObject({ ...entries, ...required, type: v.picklist(scalarTypes) }),
    v.strictObject({
      ...entries,
      ...required,
      type: v.literal("timestamp"),
      unit: v.exactOptional(v.picklist(values["schema.fields[].unit"])),
    }),
    v.strictObject({
      ...entries,
      ...required,
      type: v.literal("struct"),
      fields: v.lazy(() => fieldsSchema),
    }),
    v.strictObject({
      ...entries,
      ...required,
      type: v.literal("list"),
      items: v.lazy(() => itemsSchema),
    }),
  ]);

const itemsSchema: v.GenericSchema<StreamValue> = valueSchema({});

const fieldsSchema: v.GenericSchema<StreamField[]> = v.pipe(
  v.array(
    valueSchema({
      name: v.pipe(v.string(), v.minLength(1, "A field needs a name.")),
    }),
  ),
  v.minLength(1, "A stream's schema and a struct need at least one field."),
  v.check(
    (fields) => new Set(fields.map(({ name }) => name)).size === fields.length,
    "Two fields of a stream's schema or of a struct can't have the same name.",
  ),
);

export const streamSchema: v.GenericSchema<StreamSchema> = v.strictObject({
  fields: fieldsSchema,
});
