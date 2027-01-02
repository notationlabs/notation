import * as fs from "node:fs";
import type {
  Blueprint,
  Call,
  CallRef,
  Claim,
  Condition,
  Error as BlueprintError,
  ErrorRef,
  Field,
  Mapping,
  RejectedInput,
  Unmapped,
} from "@notation/blueprints-schema";

export type {
  Blueprint,
  BlueprintError,
  Call,
  CallRef,
  Claim,
  Condition,
  ErrorRef,
  Field,
  Mapping,
  RejectedInput,
  Unmapped,
};

export function isMapped<T extends { path: string }>(
  entry: T,
): entry is Extract<T, { field: string }> {
  return "field" in entry;
}

export function loadBlueprint(filePath: string): Blueprint {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

/**
 * The call's name, or, for a call that another blueprint lists, its name and
 * that blueprint, such as `TagResource of aws/apigatewayv2/api`.
 */
export function callRefName(ref: CallRef): string {
  return typeof ref === "string" ? ref : `${ref.call} of ${ref.blueprintId}`;
}

/**
 * True if the calls name the call of the blueprint itself. A call of another
 * blueprint is never one of them, even when it has the same name.
 */
export function namesCall(calls: CallRef[] | undefined, call: string) {
  return calls?.includes(call) ?? false;
}

/** The error's code, or status, and kind, such as `10052 already exists`. */
export function errorId(error: ErrorRef & { status?: number }): string {
  return `${error.code ?? `status ${error.status}`} ${error.kind}`;
}

const SCALAR = /^[a-z]+$/;
const LIST = /^list<(.+)>$/;
const MAP = /^map<string, (.+)>$/;
const SHAPES = new Set(["", "list", "map", "map map"]);

/**
 * Splits a type such as `map<string, map<string, enum>>` into its
 * collections, outermost first, and the type of its innermost entries:
 * `["map", "map"]` and `enum`.
 */
export function parseType(type: string): {
  collections: ("list" | "map")[];
  item: string;
} {
  const collections: ("list" | "map")[] = [];
  let rest = type;
  for (;;) {
    const list = LIST.exec(rest);
    const map = list ? undefined : MAP.exec(rest);
    if (list) collections.push("list");
    else if (map) collections.push("map");
    else break;
    rest = (list ?? map)![1]!;
  }
  // The schema allows a list or a map of a scalar, and a map of maps of one.
  const shape = collections.join(" ");
  if (!SCALAR.test(rest) || !SHAPES.has(shape)) {
    throw new Error(`Unknown field type ${type}`);
  }
  return { collections, item: rest };
}

/**
 * Wraps the type or validator of a value's innermost entries in its
 * collections, such as `Record<string, Record<string, string>>`.
 */
export function wrapCollections(
  collections: ("list" | "map")[],
  entry: string,
  wrappers: { list: (entry: string) => string; map: (entry: string) => string },
): string {
  return collections.reduceRight(
    (inner, collection) => wrappers[collection](inner),
    entry,
  );
}

/** The fields of a blueprint by path, such as `lifecycle.rules[].id`. */
export class FieldIndex {
  readonly blueprint: Blueprint;
  private readonly fields = new Map<string, Field>();
  private readonly childPaths = new Map<string, string[]>();

  constructor(blueprint: Blueprint) {
    this.blueprint = blueprint;
    this.add("", blueprint.fields);
  }

  private add(container: string, fields: Field[]) {
    const paths: string[] = [];
    for (const field of fields) {
      const path = container ? `${container}.${field.name}` : field.name;
      if (this.fields.has(path)) {
        throw new Error(`Two fields have the path ${path}`);
      }
      this.fields.set(path, field);
      paths.push(path);
      if (field.fields) this.add(containerOf(path, field), field.fields);
    }
    this.childPaths.set(container, paths);
  }

  paths(): string[] {
    return [...this.fields.keys()];
  }

  has(path: string): boolean {
    return this.fields.has(path);
  }

  get(path: string): Field {
    const field = this.fields.get(path);
    if (!field) throw new Error(`The blueprint has no field ${path}`);
    return field;
  }

  /**
   * The paths of the fields in a container: `""` for the top-level fields,
   * an object field's path, or a list or map field's path and `[]`.
   */
  children(container: string): string[] {
    const paths = this.childPaths.get(container);
    if (!paths) throw new Error(`${container} has no fields`);
    return paths;
  }

  /** Such as `lifecycle.rules[]` for `lifecycle.rules`. */
  container(path: string): string {
    return containerOf(path, this.get(path));
  }

  /** The paths of the fields that a field is inside, innermost first. */
  ancestors(path: string): string[] {
    const out: string[] = [];
    let current = path;
    while (current.includes(".")) {
      current = current.slice(0, current.lastIndexOf(".")).replace(/\[\]$/, "");
      out.push(current);
    }
    return out;
  }

  /** True if the blueprint lists the values that the field accepts. */
  hasValues(path: string): boolean {
    return (this.get(path).values?.length ?? 0) > 0;
  }

  call(name: string): Call {
    const call = this.blueprint.calls.find((c) => c.name === name);
    if (!call) throw new Error(`The blueprint has no call ${name}`);
    return call;
  }

  /**
   * The errors that a call can return, in the blueprint's order. An error
   * without `calls` counts for every call, both when it has `everyCall` and
   * when the blueprint doesn't record its calls, so that the draft handles
   * it wherever it can come.
   */
  errorsOf(call: string): BlueprintError[] {
    return this.blueprint.errors.filter(
      (error) => !error.calls || error.calls.includes(call),
    );
  }
}

function containerOf(path: string, field: Field): string {
  // A path has one `[]` for a list or map field, however deep its entries
  // are nested, as the blueprints' paths have.
  return parseType(field.type).collections.length > 0 ? `${path}[]` : path;
}

/** True if the call refuses a request that leaves out the field. */
export function isRequiredBy(field: Field, call: string): boolean {
  return field.requiredBy?.some((entry) => entry.call === call) ?? false;
}

/**
 * The validator and TS type of a `timestamp` field's value, which are those of
 * the value that the provider's Blueprints clients take and return.
 */
export type Timestamp = { validator: string; type: string };

/**
 * Emits valibot validators for blueprint fields. Objects, lists and maps are
 * inlined. Excluded fields are left out of an object.
 */
export class BlueprintEmitter {
  /** Facts about fields inside a value that the validator doesn't check. */
  readonly report: string[] = [];

  /** The sensitive fields inside the values emitted so far. */
  readonly sensitive: string[] = [];

  /** Whether a value emitted so far is checked against `values`. */
  usesValues = false;

  private readonly index: FieldIndex;
  private readonly excluded: (path: string) => boolean;
  private readonly required: (path: string) => boolean;
  private readonly timestamp: Timestamp;
  private readonly unsupported: string[];

  constructor(
    index: FieldIndex,
    excluded: (path: string) => boolean,
    /** Whether the request that sends the value must send the field. */
    required: (path: string) => boolean,
    timestamp: Timestamp,
    /** The paths of the members that the validator refuses. */
    unsupported: string[] = [],
  ) {
    this.index = index;
    this.unsupported = unsupported;
    this.timestamp = timestamp;
    this.excluded = excluded;
    this.required = required;
  }

  /**
   * Returns valibot code that validates the field, such as
   * `v.array(v.string())`.
   */
  value(path: string): string {
    const field = this.index.get(path);
    const { collections, item } = parseType(field.type);
    const entry =
      item === "object"
        ? this.refusing(
            path,
            this.object(
              this.index.container(path),
              field.role === "output",
              field.exactlyOneMember !== undefined,
            ),
          )
        : this.scalar(path, item);

    return wrapCollections(collections, entry, {
      list: (inner) => `v.array(${inner})`,
      map: (inner) => `v.record(v.string(), ${inner})`,
    });
  }

  // `v.object` accepts a member that it doesn't know, and the request would
  // send it. A strict object would also refuse a read with a new member. The
  // check comes before the object, which drops the member.
  private refusing(path: string, validator: string): string {
    const names = this.unsupported
      .filter((member) => this.index.ancestors(member)[0] === path)
      .map((member) => this.index.get(member).name);
    const checks = names.map(
      (name) =>
        `v.check((value) => value?.[${JSON.stringify(name)}] === undefined, ${JSON.stringify(`This resource doesn't support ${name}`)})`,
    );
    return checks.length
      ? `v.pipe(v.any(), ${checks.join(", ")}, ${validator})`
      : validator;
  }

  // When members of the object are required for some values of a sibling
  // enum, the validator is a `v.variant` on that enum, with a case for each
  // value. An output object can have output fields. An input object can't,
  // because a request would send them.
  private object(
    container: string,
    output: boolean,
    oneMember: boolean,
  ): string {
    const members = this.index
      .children(container)
      .filter((path) => !this.excluded(path));

    for (const path of members) {
      const field = this.index.get(path);
      if (field.role === "output" && !output) {
        throw new Error(
          `${path} is an output field inside an input value. Exclude it with the reason.`,
        );
      }
      if (field.sensitive) this.sensitive.push(path);
    }

    // A strict object refuses a second member, which `v.object` would drop.
    if (oneMember && !output && members.length > 0) {
      const cases = members.map(
        (path) => `v.strictObject({\n${this.member(path, true)}\n})`,
      );
      return cases.length === 1
        ? cases[0]!
        : `v.union([\n${cases.join(",\n")},\n])`;
    }

    const { discriminator, cases, unchecked } = objectCases(
      this.index,
      members,
      this.required,
    );
    for (const { path, when } of unchecked) {
      this.report.push(
        `${path}: optional, since the validator can't check that it is required when ${describeCondition(when)}`,
      );
    }
    if (!discriminator) {
      return `v.object({\n${members.map((path) => this.member(path, this.required(path))).join("\n")}\n})`;
    }

    const enumField = this.index.get(discriminator);
    const literals = cases.map(({ value, members }) => {
      const entries = members.map(({ path, required }) =>
        path === discriminator
          ? `${jsDocOf(enumField, "  ")}  ${propertyKey(enumField.name)}: v.literal(${JSON.stringify(value)}),`
          : this.member(path, required),
      );
      return `v.object({\n${entries.join("\n")}\n})`;
    });

    return `v.variant(${JSON.stringify(enumField.name)}, [\n${literals.join(",\n")},\n])`;
  }

  // A blueprint's `values` are the values that the provider accepts, so a
  // field with values is checked against them, as the `values` export of the
  // blueprint's module in its Blueprints package lists them. An input leaves
  // out the values that only a read returns, which a request can't send.
  private scalar(path: string, item: string): string {
    const sendable = sendableValues(this.index.get(path));
    if (sendable) {
      return `v.picklist([${sendable.map((value) => JSON.stringify(value)).join(", ")}])`;
    }
    if (this.index.hasValues(path)) {
      this.usesValues = true;
      return `v.picklist(values${propertyAccess(path)})`;
    }
    // The AWS clients have their own type for JSON, which `unknown` doesn't fit.
    if (item === "json" && this.index.blueprint.provider === "AWS") {
      return "v.any()";
    }
    return scalar(item, path, this.timestamp);
  }

  private member(path: string, required: boolean): string {
    const field = this.index.get(path);
    const value = this.value(path);
    return `${jsDocOf(field, "  ")}  ${propertyKey(field.name)}: ${required ? value : `v.optional(${value})`},`;
  }
}

/** The members that an object can have when its discriminator has the value. */
export type ObjectCase = {
  value: string;
  members: { path: string; required: boolean }[];
};

/**
 * Finds the discriminator of an object, which is the member that the most
 * `requiredWhen` conditions of its siblings depend on. Only a required enum can
 * be one. `cases` has the members that the provider accepts with each value of
 * the discriminator, as the client's request type has. `unchecked` has the
 * conditions that the cases don't express. Without a discriminator, that is all
 * of them.
 */
export function objectCases(
  index: FieldIndex,
  members: string[],
  isRequired: (path: string) => boolean,
): {
  discriminator?: string;
  cases: ObjectCase[];
  unchecked: { path: string; when: Condition }[];
} {
  const conditions = members
    .map((path) => ({ path, when: index.get(path).requiredWhen }))
    .filter(
      (entry): entry is { path: string; when: Condition } => !!entry.when,
    );
  const counts = new Map<string, number>();
  for (const { when } of conditions) {
    if (
      when.is &&
      members.includes(when.field) &&
      index.get(when.field).type === "enum" &&
      isRequired(when.field)
    ) {
      counts.set(when.field, (counts.get(when.field) ?? 0) + 1);
    }
  }
  const [discriminator] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  if (discriminator === undefined) return { cases: [], unchecked: conditions };

  const field = index.get(discriminator);
  const cases = (sendableValues(field) ?? field.values!).map((value) => ({
    value,
    members: members
      .filter((path) => {
        const when = index.get(path).acceptedWhen;
        return !(
          when?.field === discriminator &&
          when.is &&
          !when.is.includes(value)
        );
      })
      .map((path) => {
        const when = index.get(path).requiredWhen;
        return {
          path,
          required:
            isRequired(path) ||
            (when?.field === discriminator && !!when.is?.includes(value)),
        };
      }),
  }));
  const unchecked = conditions.filter(
    ({ when }) => !(when.field === discriminator && when.is),
  );
  return { discriminator, cases, unchecked };
}

// The blueprint types whose values the client types as numbers.
const NUMBERS = new Set(["integer", "long", "double", "float", "number"]);

/** Returns the validator of a field without values. */
function scalar(type: string, path: string, timestamp: Timestamp) {
  switch (type) {
    case "string":
    case "binary":
      return "v.string()";
    case "integer":
    case "long":
      return "v.pipe(v.number(), v.integer())";
    case "number":
      return "v.number()";
    case "boolean":
      return "v.boolean()";
    case "timestamp":
      return timestamp.validator;
    case "json":
      return "v.unknown()";
    case "enum":
      throw new Error(`The enum ${path} has no values`);
    default:
      throw new Error(`No validator for the type ${type} of ${path}`);
  }
}

/**
 * An inline TS type for a field's value in a request. A member of an object
 * is optional unless `required` returns true for it. A field with
 * values has the type of an entry of its list in the `values` of the
 * blueprint's module, and sets `uses.values`.
 */
export function requestType(
  index: FieldIndex,
  path: string,
  required: (path: string) => boolean,
  uses: { values: boolean },
  timestamp: Timestamp,
): string {
  const field = index.get(path);
  const { collections, item } = parseType(field.type);
  let entry: string;

  if (item === "object") {
    const members = index
      .children(index.container(path))
      .filter((member) => index.get(member).role !== "output")
      .map((member) => {
        const name = propertyKey(index.get(member).name);
        const optional = required(member) ? "" : "?";
        return `${name}${optional}: ${requestType(index, member, required, uses, timestamp)};`;
      });
    entry = `{ ${members.join(" ")} }`;
  } else if (index.hasValues(path)) {
    uses.values = true;
    entry = `(typeof values)[${JSON.stringify(path)}][number]`;
    const readOnly = sendableValues(field) && field.readOnlyValues!.values;
    if (readOnly) {
      entry = `Exclude<${entry}, ${readOnly.map((value) => JSON.stringify(value)).join(" | ")}>`;
    }
  } else {
    entry =
      item === "json" && index.blueprint.provider === "AWS"
        ? "any"
        : scalarType(field, timestamp);
  }

  return wrapCollections(collections, entry, {
    list: (inner) => `Array<${inner}>`,
    map: (inner) => `Record<string, ${inner}>`,
  });
}

function scalarType(field: Field, timestamp: Timestamp): string {
  const { item } = parseType(field.type);
  if (NUMBERS.has(item)) return "number";
  if (item === "boolean") return "boolean";
  if (item === "timestamp") return timestamp.type;
  if (item === "json") return "unknown";
  return "string";
}

/**
 * The values of an input field that a request can send, when the blueprint
 * says that some of its values only a read returns.
 */
function sendableValues(field: Field): string[] | undefined {
  if (field.role !== "input" || !field.readOnlyValues || !field.values) {
    return undefined;
  }
  const readOnly = new Set<string>(field.readOnlyValues.values);
  return field.values.filter((value) => !readOnly.has(value));
}

/** `.name`, or `["name"]` when the name isn't an identifier. */
export function propertyAccess(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name)
    ? `.${name}`
    : `[${JSON.stringify(name)}]`;
}

/** A name as an object literal's key, quoted when it isn't an identifier. */
export function propertyKey(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
}

export function describeCondition(condition: Condition): string {
  if (condition.is) return `${condition.field} is ${condition.is.join(" or ")}`;
  return `${condition.field} is ${condition.set ? "set" : "unset"}`;
}

/** A doc comment of a field's description, constraint and default. */
export function jsDocOf(field: Field, indent: string): string {
  const lines: string[] = [];
  if (field.description) lines.push(field.description);
  if (field.constraints) lines.push(`Constraint: ${field.constraints}`);

  const fallback = field.readWhenNeverSet;
  if (fallback?.value !== undefined) {
    lines.push(`Default: \`${fallback.value}\`.`);
  } else if (fallback?.assigned) {
    lines.push("Default: chosen by the provider.");
  } else if (fallback?.omitted) {
    lines.push("Default: the read leaves it out.");
  }

  if (lines.length === 0) return "";
  const text = lines.join("\n\n").replace(/\*\//g, "*\\/");
  const all = text.split("\n");
  if (all.length === 1) return `${indent}/** ${text} */\n`;
  return `${indent}/**\n${all.map((line) => `${indent} * ${line}`.trimEnd()).join("\n")}\n${indent} */\n`;
}
