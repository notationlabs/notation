import * as fs from "node:fs";
import type {
  Blueprint,
  Call,
  CallRef,
  CallRefs,
  Calls,
  Condition,
  Error as BlueprintError,
  ErrorRef,
  Field,
  Mapping,
  Unmapped,
} from "@notation/blueprints-schema";

export type {
  Blueprint,
  BlueprintError,
  Call,
  CallRef,
  CallRefs,
  Calls,
  Condition,
  ErrorRef,
  Field,
  Mapping,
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

export function callList(calls: Calls | null | undefined): string[] {
  if (calls === null || calls === undefined) return [];
  return typeof calls === "string" ? [calls] : calls;
}

/**
 * The calls that a field's `changeCall` or `readCall`, or a refusal's `calls`,
 * name, each by its name or as a call of another blueprint of the service.
 */
export function callRefList(calls: CallRefs | null | undefined): CallRef[] {
  if (calls === null || calls === undefined) return [];
  return Array.isArray(calls) ? calls : [calls];
}

/**
 * The call's name, or, for a call that another blueprint lists, its name and
 * that blueprint, such as `TagResource of aws/apigatewayv2/api`.
 */
export function callRefName(ref: CallRef): string {
  return typeof ref === "string" ? ref : `${ref.call} of ${ref.blueprint}`;
}

/**
 * True if the calls name the call of the blueprint itself. A call of another
 * blueprint is never one of them, even when it has the same name.
 */
export function namesCall(calls: CallRefs | null | undefined, call: string) {
  return callRefList(calls).includes(call);
}

/** The error's code, or status, and kind, such as `10052 already exists`. */
export function errorId(error: ErrorRef & { status?: number }): string {
  return `${error.code ?? `status ${error.status}`} ${error.kind}`;
}

const TYPE = /^(?:(list|map)<(?:string, )?)?([a-z]+)>?$/;

/** Splits a type such as `map<string, enum>` into `map` and `enum`. */
export function parseType(type: string): {
  collection?: "list" | "map";
  item: string;
} {
  const match = TYPE.exec(type);
  if (!match) throw new Error(`Unknown field type ${type}`);
  return {
    collection: match[1] as "list" | "map" | undefined,
    item: match[2]!,
  };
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

  /** The errors that a call can return, in the blueprint's order. */
  errorsOf(call: string): BlueprintError[] {
    return this.blueprint.errors.filter(
      (error) => !error.calls || error.calls.includes(call),
    );
  }
}

function containerOf(path: string, field: Field): string {
  return parseType(field.type).collection ? `${path}[]` : path;
}

/** True if the call refuses a request that leaves out the field. */
export function requiredBy(field: Field, call: string): boolean {
  return field.required?.some((entry) => entry.call === call) ?? false;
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

  constructor(
    index: FieldIndex,
    excluded: (path: string) => boolean,
    /** Whether the request that sends the value must send the field. */
    required: (path: string) => boolean,
    timestamp: Timestamp,
  ) {
    this.index = index;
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
    const { collection, item } = parseType(field.type);
    const entry =
      item === "object"
        ? this.object(this.index.container(path), field.role === "output")
        : this.scalar(path, item);

    if (collection === "list") return `v.array(${entry})`;
    if (collection === "map") return `v.record(v.string(), ${entry})`;
    return entry;
  }

  // When members of the object are required for some values of a sibling
  // enum, the validator is a `v.variant` on that enum, with a case for each
  // value. An output object can have output fields. An input object can't,
  // because a request would send them.
  private object(container: string, output: boolean): string {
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

    const discriminator = this.discriminator(container, members);
    if (!discriminator) {
      return `v.object({\n${members.map((path) => this.member(path, this.required(path))).join("\n")}\n})`;
    }

    const cases = this.index.get(discriminator).values!.map((value) => {
      const entries = members.map((path) => {
        const field = this.index.get(path);
        if (path === discriminator) {
          return `${jsDocOf(field, "  ")}  ${propertyKey(field.name)}: v.literal(${JSON.stringify(value)}),`;
        }

        const required =
          this.required(path) ||
          (!!field.requiredWhen &&
            field.requiredWhen.field === discriminator &&
            field.requiredWhen.is!.includes(value));
        return this.member(path, required);
      });

      return `v.object({\n${entries.join("\n")}\n})`;
    });

    return `v.variant(${JSON.stringify(this.index.get(discriminator).name)}, [\n${cases.join(",\n")},\n])`;
  }

  /**
   * Returns the sibling enum that every `requiredWhen` in the object depends
   * on, when a `v.variant` can check all of them. Otherwise it adds each
   * condition to `report` and returns undefined.
   */
  private discriminator(container: string, members: string[]) {
    const conditions = members
      .map((path) => ({ path, when: this.index.get(path).requiredWhen }))
      .filter(
        (entry): entry is { path: string; when: Condition } => !!entry.when,
      );
    if (conditions.length === 0) return undefined;

    const target = conditions[0]!.when.field;
    const enumField = this.index.has(target)
      ? this.index.get(target)
      : undefined;
    const expressible =
      members.includes(target) &&
      enumField?.type === "enum" &&
      this.required(target) &&
      conditions.every(({ when }) => when.field === target && when.is);
    if (expressible) return target;

    for (const { path, when } of conditions) {
      this.report.push(
        `${path}: optional, since the validator can't check that it is required when ${describeCondition(when)}`,
      );
    }

    return undefined;
  }

  // A blueprint's `values` are the values that the provider accepts, so a
  // field with values is checked against them, as the `values` export of the
  // blueprint's module in its Blueprints package lists them.
  private scalar(path: string, item: string): string {
    if (this.index.hasValues(path)) {
      this.usesValues = true;
      return `v.picklist(values${propertyAccess(path)})`;
    }
    return scalar(item, path, this.timestamp);
  }

  private member(path: string, required: boolean): string {
    const field = this.index.get(path);
    const value = this.value(path);
    return `${jsDocOf(field, "  ")}  ${propertyKey(field.name)}: ${required ? value : `v.optional(${value})`},`;
  }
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
  const { collection, item } = parseType(field.type);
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
  } else {
    entry = scalarType(field, timestamp);
  }

  if (collection === "list") return `Array<${entry}>`;
  if (collection === "map") return `Record<string, ${entry}>`;
  return entry;
}

function scalarType(field: Field, timestamp: Timestamp): string {
  const { item } = parseType(field.type);
  if (NUMBERS.has(item)) return "number";
  if (item === "boolean") return "boolean";
  if (item === "timestamp") return timestamp.type;
  if (item === "json") return "unknown";
  return "string";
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
  if (field.constraint) lines.push(`Constraint: ${field.constraint}`);

  const fallback = field.default;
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
