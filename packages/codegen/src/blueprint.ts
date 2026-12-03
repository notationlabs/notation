import * as fs from "node:fs";
import type {
  Blueprint,
  Call,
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
  Calls,
  Condition,
  ErrorRef,
  Field,
  Mapping,
  Unmapped,
};

/** Whether a path in a call's request or response maps to a field. */
export function isMapped(entry: Mapping | Unmapped): entry is Mapping {
  return "field" in entry;
}

export function loadBlueprint(filePath: string): Blueprint {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export function callList(calls: Calls | null | undefined): string[] {
  if (calls === null || calls === undefined) return [];
  return typeof calls === "string" ? [calls] : calls;
}

/** An error's id in a mapping: its code and kind, or status and kind. */
export function errorId(error: ErrorRef & { status?: number }): string {
  return `${error.code ?? `status ${error.status}`} ${error.kind}`;
}

const TYPE = /^(?:(list|map)<(?:string, )?)?([a-z]+)>?$/;

/**
 * The parts of a field's type: `list`, `map` or none, and the type of the
 * value or of each entry.
 */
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
      if (this.fields.has(path))
        throw new Error(`Two fields have the path ${path}`);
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

  /** The container of a field's own fields. */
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

/** True if a path is the field at `root`, or a field inside it. */
export function within(path: string, root: string): boolean {
  return (
    root === "" ||
    path === root ||
    path.startsWith(`${root}.`) ||
    path.startsWith(`${root}[].`)
  );
}

/** True if the call refuses a request that leaves out the field. */
export function requiredBy(field: Field, call: string): boolean {
  return field.required?.some((entry) => entry.call === call) ?? false;
}

/**
 * Emits valibot validators for blueprint fields. Objects, lists and maps are
 * inlined. Excluded fields are left out of an object.
 */
export class BlueprintEmitter {
  /** Facts about fields inside a value that the validator doesn't check. */
  readonly report: string[] = [];

  /** The sensitive fields inside the values emitted so far. */
  readonly sensitive: string[] = [];

  private readonly index: FieldIndex;
  private readonly excluded: (path: string) => boolean;
  private readonly required: (path: string) => boolean;

  constructor(
    index: FieldIndex,
    excluded: (path: string) => boolean,
    /** Whether the value's request refuses to leave out the field. */
    required: (path: string) => boolean,
  ) {
    this.index = index;
    this.excluded = excluded;
    this.required = required;
  }

  /** Returns an expression that validates the field's value. */
  value(path: string): string {
    const field = this.index.get(path);
    const { collection, item } = parseType(field.type);
    const entry =
      item === "object"
        ? this.object(this.index.container(path), field.role === "output")
        : scalar(item, field.values, path);

    if (collection === "list") return `v.array(${entry})`;
    if (collection === "map") return `v.record(v.string(), ${entry})`;
    return entry;
  }

  // An object whose fields are required when a sibling enum has some value
  // becomes a variant on that enum, with a case per value.
  // An output object can hold output fields. An input object can't, since
  // a request would send them.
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

  // The sibling enum that every `requiredWhen` in the object is on, if the
  // validator can check them all. Each other condition is reported.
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

  private member(path: string, required: boolean): string {
    const field = this.index.get(path);
    const value = this.value(path);
    return `${jsDocOf(field, "  ")}  ${propertyKey(field.name)}: ${required ? value : `v.optional(${value})`},`;
  }
}

// A blueprint's `values` are the values that the provider accepts, so a
// string with values is checked like an enum.
function scalar(type: string, values: string[] | undefined, path: string) {
  switch (type) {
    case "string":
      return values?.length ? picklist(values) : "v.string()";
    case "binary":
      return "v.string()";
    case "integer":
    case "long":
      return "v.pipe(v.number(), v.integer())";
    case "boolean":
      return "v.boolean()";
    case "enum":
      if (!values?.length) throw new Error(`The enum ${path} has no values`);
      return picklist(values);
    default:
      throw new Error(`No validator for the type ${type} of ${path}`);
  }
}

function picklist(values: string[]) {
  return values.length === 1
    ? `v.literal(${JSON.stringify(values[0])})`
    : `v.picklist(${JSON.stringify(values)})`;
}

/**
 * An inline TS type for a field's value in a request. A member of an object
 * is optional unless `required` says the request needs it.
 */
export function requestType(
  index: FieldIndex,
  path: string,
  required: (path: string) => boolean,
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
        return `${name}${optional}: ${requestType(index, member, required)};`;
      });
    entry = `{ ${members.join(" ")} }`;
  } else {
    entry = scalarType(field);
  }

  if (collection === "list") return `Array<${entry}>`;
  if (collection === "map") return `Record<string, ${entry}>`;
  return entry;
}

function scalarType(field: Field): string {
  const { item } = parseType(field.type);
  if ((item === "enum" || item === "string") && field.values?.length) {
    return field.values.map((value) => JSON.stringify(value)).join(" | ");
  }
  if (item === "integer" || item === "long") return "number";
  if (item === "boolean") return "boolean";
  return "string";
}

/**
 * An inline TS type for a field's value in a response. `nulls` says whether
 * a member of an object can be `null`.
 */
export function responseType(
  index: FieldIndex,
  path: string,
  nulls: boolean,
): string {
  const field = index.get(path);
  const { collection, item } = parseType(field.type);
  let entry: string;

  if (item === "object") {
    const members = index.children(index.container(path)).map((member) => {
      const name = propertyKey(index.get(member).name);
      return `${name}?: ${responseType(index, member, nulls)}${nulls ? " | null" : ""};`;
    });
    entry = `{ ${members.join(" ")} }`;
  } else {
    entry = scalarType(field);
  }

  if (collection === "list") return `Array<${entry}>`;
  if (collection === "map") return `Record<string, ${entry}>`;
  return entry;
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
