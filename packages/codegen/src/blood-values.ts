import type { BloodMember, BloodType } from "@notation/blueprints-blood";
import {
  isRequiredBy,
  objectCases,
  parseType,
  wrapCollections,
} from "./blueprint.ts";
import { kebab, pascal, wrap } from "./code.ts";
import type { Param, Plan } from "./draft.ts";

const JSON_VALUE = "std.json.Value";

/**
 * The Blood type of an input, the method of `std.json.Value` that reads it, and
 * the function of `notation.cloudflare.nested` that reads it or refuses, keyed
 * by the input's type in the blueprint.
 */
export const SCALARS: Record<
  string,
  { type: string; as: string; read: string }
> = {
  string: { type: "str", as: "as_str", read: "text_in" },
  enum: { type: "str", as: "as_str", read: "text_in" },
  integer: { type: "i64", as: "as_i64", read: "integer_in" },
  long: { type: "i64", as: "as_i64", read: "integer_in" },
  number: { type: "f64", as: "as_f64", read: "number_in" },
  double: { type: "f64", as: "as_f64", read: "number_in" },
  float: { type: "f64", as: "as_f64", read: "number_in" },
  boolean: { type: "bool", as: "as_bool", read: "bool_in" },
};

// The same list as in @notation/blueprints-blood, which doesn't export it.
const KEYWORDS = new Set(
  "match mut move priv fn struct enum let if else for while loop break continue return provide const test namespace region recur requires ensures self true false try".split(
    " ",
  ),
);

/**
 * Returns the name in Blood's style, such as `virtual_network_id`. Adds `_` to
 * a name that is a keyword.
 */
export function snake(name: string): string {
  const words = kebab(name).replace(/-/g, "_");
  return KEYWORDS.has(words) ? `${words}_` : words;
}

/** Returns the text as a Blood string literal. */
export function text(value: string): string {
  return JSON.stringify(value).replace(/\$/g, "$$$$");
}

export function docs(
  paragraphs: (string | undefined)[],
  indent = "",
): string[] {
  return paragraphs
    .filter((entry): entry is string => Boolean(entry))
    .flatMap((entry, i) => [
      ...(i > 0 ? ["///"] : []),
      ...wrap(entry.replace(/\s*\n\s*/g, " ").trim(), 80).map(
        (line) => `/// ${line}`,
      ),
    ])
    .map((line) => indent + line);
}

export function sentence(words: string): string {
  const start = words.charAt(0).toUpperCase() + words.slice(1);
  return /[.!?]$/.test(start) ? start : `${start}.`;
}

/** Returns the error for something that the generator can't write in Blood. */
export function unsupported({ blueprint }: Plan, reason: string): Error {
  return new Error(
    `${blueprint.id}: The generator can't write this in Blood yet: ${reason}.`,
  );
}

/** Whether the value is a list, a map or an object, and not a single value. */
export function isNested(param: Param): boolean {
  const { collections, item } = parseType(param.field.type);
  return collections.length > 0 || item === "object";
}

function topOf(path: string): string {
  return path.split(/[.[]/, 1)[0]!;
}

/**
 * Whether the app gives the value as a `notation.Reference`. A JSON value needs
 * none, because it can contain an output itself.
 */
function isReference({ index, spec }: Plan, path: string): boolean {
  const { references, type } = index.get(path);
  return Boolean(
    references &&
    spec.fields[topOf(path)]?.external &&
    parseType(type).item !== "json",
  );
}

/** Returns the members that an app can give. */
function membersOf({ index }: Plan, path: string): string[] {
  return index
    .children(index.container(path))
    .filter((member) => index.get(member).role !== "output");
}

/** Throws if the value, or a value inside it, has no type in Blood. */
export function checkValue(plan: Plan, path: string) {
  const { type } = plan.index.get(path);
  const { collections, item } = parseType(type);
  const inside = collections.length > 0 || path !== topOf(path);
  if (plan.index.get(path).sensitive && path !== topOf(path)) {
    throw unsupported(plan, `${path}, a secret inside another value`);
  }
  if (item === "object") {
    for (const member of membersOf(plan, path)) checkValue(plan, member);
  } else if (!SCALARS[item] && !(inside && item === "json")) {
    throw unsupported(plan, `${path}, of the type ${type}`);
  } else if (isReference(plan, path) && SCALARS[item]?.type !== "str") {
    throw unsupported(plan, `${path}, a reference that isn't text`);
  }
}

/** The name of the type of a value, such as `AiGatewayPolicyActionPeriod`. */
function typeName(plan: Plan, path: string): string {
  return (
    plan.name +
    path
      .split(/[.[\]]+/)
      .map(pascal)
      .join("")
  );
}

/** Returns the Blood type of a value that an app gives. */
export function optionType(plan: Plan, path: string): string {
  const field = plan.index.get(path);
  if (field.sensitive) return "notation.Credential";
  const { collections, item } = parseType(field.type);
  const entry = isReference(plan, path)
    ? "notation.Reference"
    : field.values || item === "object"
      ? typeName(plan, path)
      : item === "json"
        ? JSON_VALUE
        : SCALARS[item]!.type;
  return wrapCollections(collections, entry, {
    list: (inner) => `Vec<${inner}>`,
    map: (inner) => `Map<str, ${inner}>`,
  });
}

/** Returns the variant of each value, such as `NoLimit` for `no-limit`. */
function variantsOf(plan: Plan, path: string, values: string[]) {
  const variants = values.map((entry) => ({ entry, variant: pascal(entry) }));
  const names = variants.map(({ variant }) => variant);
  if (
    // `Self` is a keyword in Blood.
    names.some((name) => !/^(?!Self$)[A-Z][A-Za-z0-9]*$/.test(name)) ||
    new Set(names).size !== names.length
  ) {
    throw new Error(
      `${plan.blueprint.id}: The values of ${path} can't be variants of ${typeName(plan, path)} in Blood`,
    );
  }
  return variants.map(({ entry, variant }) => ({
    variant,
    rename:
      kebab(variant) === entry ? [] : [`    @std.Json(rename: ${text(entry)})`],
  }));
}

function enumType(plan: Plan, path: string): string {
  const { values = [], readOnlyValues } = plan.index.get(path);
  const readOnly: readonly string[] = readOnlyValues?.values ?? [];
  const sent = values.filter((entry) => !readOnly.includes(entry));
  return [
    "@derive(std.Json, Copy)",
    '@std.Json(rename_all: "kebab-case")',
    `pub enum ${typeName(plan, path)} {`,
    ...variantsOf(plan, path, sent).flatMap(({ variant, rename }) => [
      ...rename,
      `    ${variant}`,
    ]),
    "}",
  ].join("\n");
}

/** Writes the field of a member of an object. */
function memberLines(
  plan: Plan,
  { path, required }: { path: string; required: boolean },
  prefix: string,
): string[] {
  const field = plan.index.get(path);
  const name = snake(field.name);
  const type = optionType(plan, path);
  const attributes = [
    ...(name === field.name ? [] : [`rename: ${text(field.name)}`]),
    ...(required ? [] : ["omit_empty"]),
  ];
  const unset = field.readWhenNeverSet?.value;
  return [
    ...docs([
      field.description && sentence(field.description),
      field.constraints && sentence(field.constraints),
      unset !== undefined && !required ? `Default: \`${unset}\`.` : undefined,
    ]),
    ...(attributes.length ? [`@std.Json(${attributes.join(", ")})`] : []),
    `${prefix}${name}: ${required ? type : `Option<${type}> = .None`}`,
  ];
}

function checkNames(plan: Plan, path: string, members: string[]) {
  const names = members.map((member) => snake(plan.index.get(member).name));
  const wrong = members.find((_, i) => !/^[a-z_][a-z0-9_]*$/.test(names[i]!));
  if (wrong) throw unsupported(plan, `${wrong}, which can't be a name`);
  if (new Set(names).size !== names.length) {
    throw new Error(
      `${plan.blueprint.id}: Two members of ${path} have the same name in Blood`,
    );
  }
}

/**
 * Writes the type of an object. It is an enum if the object has a discriminator,
 * so that an app can give only the members that go with the chosen value.
 */
function objectType(plan: Plan, path: string): string {
  const { index, operations } = plan;
  const members = membersOf(plan, path);
  checkNames(plan, path, members);
  const isRequired = (member: string) =>
    isRequiredBy(index.get(member), operations.create.call.name);
  const { discriminator, cases } = objectCases(index, members, isRequired);
  const indented = (lines: string[], spaces: number) =>
    lines.map((line) => " ".repeat(spaces) + line);

  if (!discriminator) {
    return [
      "@derive(std.Json)",
      `pub struct ${typeName(plan, path)} {`,
      ...members.flatMap((member) =>
        indented(
          memberLines(
            plan,
            { path: member, required: isRequired(member) },
            "pub ",
          ),
          4,
        ),
      ),
      "}",
    ].join("\n");
  }
  const variants = variantsOf(
    plan,
    discriminator,
    cases.map(({ value }) => value),
  );
  const tag = text(index.get(discriminator).name);
  return [
    "@derive(std.Json)",
    `@std.Json(tag: ${tag}, rename_all: "kebab-case")`,
    `pub enum ${typeName(plan, path)} {`,
    ...variants.flatMap(({ variant, rename }, i) => {
      const fields = cases[i]!.members.filter(
        (member) => member.path !== discriminator,
      );
      if (!fields.length) return [...rename, `    ${variant}`];
      return [
        ...rename,
        `    ${variant} {`,
        ...fields.flatMap((member) =>
          indented(memberLines(plan, member, ""), 8),
        ),
        "    }",
      ];
    }),
    "}",
  ].join("\n");
}

/**
 * Returns the types that an app needs to give the value, keyed by their names.
 * A type comes after the types that it uses.
 */
export function typesOf(plan: Plan, path: string): [string, string][] {
  const field = plan.index.get(path);
  if (isReference(plan, path)) return [];
  if (field.values) return [[typeName(plan, path), enumType(plan, path)]];
  if (parseType(field.type).item !== "object") return [];

  const members = membersOf(plan, path);
  const { discriminator } = objectCases(plan.index, members, (member) =>
    isRequiredBy(plan.index.get(member), plan.operations.create.call.name),
  );
  return [
    ...members
      .filter((member) => member !== discriminator)
      .flatMap((member) => typesOf(plan, member)),
    [typeName(plan, path), objectType(plan, path)],
  ];
}

/** Whether the type is the generic type, such as `Vec`. */
const isA = ({ type }: BloodType, generic: string) =>
  type.startsWith(`${generic}<`);

/** Throws if the SDK takes another type than the scalar that the app gives. */
export function checkType(
  plan: Plan,
  path: string,
  sent: BloodType,
  type: string,
) {
  if (sent.variants ? type === "str" : sent.type === type) return;
  throw unsupported(plan, `${path} as ${sent.type}`);
}

/**
 * Writes the code that converts lists, maps and objects between the JSON in the
 * params and the types of a call in the SDK. Each object has a function, such as
 * `create_action`, which `functions` returns.
 */
export class Conversions {
  #plan: Plan;
  #functions = new Map<string, string>();

  constructor(plan: Plan) {
    this.#plan = plan;
  }

  functions(): string[] {
    return [...this.#functions.values()];
  }

  /**
   * Returns code that converts the JSON `from` to the type `to` of an input. The
   * code fails with `notation.Fault` if it can't.
   */
  input(call: string, from: string, path: string, to: BloodType): string {
    const { type } = this.#plan.index.get(path);
    return this.#input(call, from, path, parseType(type), to);
  }

  #input(
    call: string,
    from: string,
    path: string,
    { collections, item }: ReturnType<typeof parseType>,
    to: BloodType,
  ): string {
    if (isA(to, "blueprints.Nullable")) {
      const given = this.#input(
        call,
        from,
        path,
        { collections, item },
        to.of!,
      );
      return `.Value(${given})`;
    }
    const [collection, ...rest] = collections;
    if (collection) {
      if (!isA(to, collection === "list" ? "Vec" : "Map")) {
        throw unsupported(this.#plan, `${path} as ${to.type}`);
      }
      const inner = { collections: rest, item };
      const entry = this.#input(call, "item", path, inner, to.of!);
      return `notation.cloudflare.nested.${collection}_in(${from}, ${text(path)}) { item => ${entry} }?`;
    }
    if (item === "object") {
      return `${this.#function(call, path, to, "input")}(${from})?`;
    }
    if (item === "json" && to.type === JSON_VALUE) return `${from}.clone()`;
    const scalar = SCALARS[item];
    checkType(this.#plan, path, to, scalar?.type ?? item);
    const given = `notation.cloudflare.nested.${scalar!.read}(${from}, ${text(path)})?`;
    return to.variants ? `${to.type}.of(${given})` : given;
  }

  /** Returns code that converts `from`, a value of an answer, to JSON. */
  output(from: string, path: string, type: BloodType): string {
    if (isA(type, "Option")) {
      throw unsupported(this.#plan, `${path} with items that can be null`);
    }
    if (isA(type, "Vec")) {
      const entry = this.output("item", path, type.of!);
      return `notation.value([${entry} for item in ${from}])`;
    }
    if (isA(type, "Map")) {
      const entry = this.output("item", path, type.of!);
      return `notation.cloudflare.nested.json_map(${from}) { item => ${entry} }`;
    }
    if (type.members) {
      return `${this.#function("read", path, type, "output")}(${from})`;
    }
    if (type.variants) return `notation.value(${from}.text())`;
    return type.type === JSON_VALUE
      ? `${from}.clone()`
      : `notation.value(${from})`;
  }

  /** Writes the function that converts an object, and returns its name. */
  #function(
    call: string,
    path: string,
    type: BloodType,
    side: "input" | "output",
  ): string {
    const name = `${call}_${path
      .split(/[.[\]]+/)
      .map((part) => kebab(part).replace(/-/g, "_"))
      .join("_")}`;
    const members = type.members;
    if (!members) throw unsupported(this.#plan, `${path} as ${type.type}`);

    const own = membersOf(this.#plan, path).map((member) => {
      const key = this.#plan.index.get(member).name;
      const found = members.get(key);
      if (!found) {
        throw unsupported(
          this.#plan,
          `the ${call} without ${member}, which an app can give`,
        );
      }
      return { path: member, key, member: found };
    });
    for (const [key, { optional }] of members) {
      if (
        side === "input" &&
        !optional &&
        !own.some((entry) => entry.key === key)
      ) {
        throw unsupported(
          this.#plan,
          `the ${call} that needs ${key} in ${path}, which an app can't give`,
        );
      }
    }
    // An object can't contain itself, so its name isn't needed before this.
    const code =
      side === "input"
        ? this.#inputFunction(name, call, path, type, own)
        : this.#outputFunction(name, type, own);
    const found = this.#functions.get(name);
    if (found !== undefined && found !== code) {
      throw new Error(
        `${this.#plan.blueprint.id}: Two objects have the function ${name} in Blood`,
      );
    }
    this.#functions.set(name, code);
    return name;
  }

  #inputFunction(
    name: string,
    call: string,
    path: string,
    type: BloodType,
    members: ObjectMember[],
  ): string {
    const lines = members.map(({ path, key, member }) => {
      const given = `notation.cloudflare.nested.member(from, ${text(key)})`;
      if (!member.optional) {
        return `        ${member.field}: ${this.input(call, given, path, member.type)},`;
      }
      const converted = this.input(call, "value", path, member.type);
      // `given` fails only if the closure can. A value of any JSON type is only
      // copied, and Blood refuses a `?` after code that can't fail.
      const end = converted.includes("?") ? "?" : "";
      const code = `notation.cloudflare.nested.given(${given}) { value => ${converted} }${end}`;
      return `        ${member.field}: ${code},`;
    });
    return [
      `priv fn ${name}(from: ${JSON_VALUE}) -> ${type.type} fails { notation.Fault } {`,
      `    notation.cloudflare.nested.check_object(from, ${text(path)})?`,
      "    .{",
      ...lines,
      "    }",
      "}",
    ].join("\n");
  }

  #outputFunction(
    name: string,
    type: BloodType,
    members: ObjectMember[],
  ): string {
    return [
      `priv fn ${name}(from: ${type.type}) -> ${JSON_VALUE} {`,
      "    let out = std.json.object()",
      ...members.map(
        ({ path, key, member }) =>
          `    if from.${member.field} is .Some(value) { out.push(${text(key)}, ${this.output("value", path, member.type)}) }`,
      ),
      "    out.finish()",
      "}",
    ].join("\n");
  }
}

type ObjectMember = { path: string; key: string; member: BloodMember };
