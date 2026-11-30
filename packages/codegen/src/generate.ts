import {
  BlueprintEmitter,
  FieldIndex,
  callList,
  describeCondition,
  errorId,
  isMapped,
  requiredBy,
  jsDocOf,
  parseType,
  propertyKey,
  responseType,
  within,
  type Blueprint,
  type BlueprintError,
  type Call,
  type ErrorRef,
  type Field,
} from "./blueprint.ts";
import type {
  CodegenConfig,
  ErrorAction,
  OperationCall,
  ResourceMapping,
} from "./mapping.ts";
import {
  action,
  descriptor,
  kebab,
  literal,
  literalOf,
  lowerFirst,
  matcher,
  member,
  pascal,
} from "./code.ts";

/** The resource that owns each field, or the reasons it is excluded. */
export type Ownership = Map<string, { owner?: string; excluded: string[] }>;

/**
 * Checks that every field of the blueprint is owned by exactly one of its
 * mappings, or is excluded and owned by none.
 */
export function checkOwnership(
  index: FieldIndex,
  mappings: ResourceMapping[],
): Ownership {
  const ownership: Ownership = new Map(
    index.paths().map((path) => [path, { excluded: [] }]),
  );
  for (const mapping of mappings) {
    checkRoot(index, mapping);
    for (const [path, reason] of Object.entries(mapping.exclude ?? {})) {
      if (!index.has(path)) {
        throw new Error(
          `${mapping.name}: exclude ${path}, which is not a field`,
        );
      }
      if (!inScope(path, mapping.root)) {
        throw new Error(
          `${mapping.name}: exclude ${path}, which is outside the root ${mapping.root}`,
        );
      }
      for (const [field, entry] of ownership) {
        if (within(field, path))
          entry.excluded.push(`${mapping.name}: ${reason}`);
      }
    }
  }
  for (const [path, entry] of ownership) {
    const owners = mappings.filter((mapping) => owns(mapping, path));
    if (owners.length > 1) {
      throw new Error(
        `${path} is owned by ${owners.map((m) => m.name).join(" and ")}. Exclude it from all but one.`,
      );
    }
    if (owners.length === 0 && entry.excluded.length === 0) {
      throw new Error(
        `No resource owns or excludes ${path}. Exclude it with the reason, or map it.`,
      );
    }
    entry.owner = owners[0]?.name;
  }
  return ownership;
}

function checkRoot(index: FieldIndex, mapping: ResourceMapping) {
  if (mapping.root === "") return;
  const perEntry = mapping.root.endsWith("[]");
  const { collection, item } = parseType(
    index.get(perEntry ? mapping.root.slice(0, -2) : mapping.root).type,
  );
  const valid = perEntry
    ? collection === "list" && item === "object"
    : !collection && item === "object";
  if (!valid) {
    throw new Error(
      `${mapping.name}: the root ${mapping.root} must be an object field, or a list of objects followed by []`,
    );
  }
}

// A root of `x[]` holds the fields of the entries of x, but not x.
function inScope(path: string, root: string): boolean {
  return root.endsWith("[]") ? path.startsWith(`${root}.`) : within(path, root);
}

function owns(mapping: ResourceMapping, path: string): boolean {
  if (!inScope(path, mapping.root)) return false;
  return !Object.keys(mapping.exclude ?? {}).some((excluded) =>
    within(path, excluded),
  );
}

type Param = {
  name: string;
  path: string;
  field: Field;
  propertyType: "param" | "computed";
};

type Key = { name: string; path: string; role: "primaryKey" | "secondaryKey" };

/**
 * Generates the schema module of a resource, and its api and class modules
 * when the mapping names the calls of its operations. Throws when the
 * mapping doesn't match the blueprint. `mappings` are all the mappings of
 * the blueprint, so that a resource that is part of another can depend on
 * it.
 */
export function generateResource(
  mapping: ResourceMapping,
  blueprint: Blueprint,
  config: CodegenConfig,
  mappings: ResourceMapping[],
) {
  const index = new FieldIndex(blueprint);
  // How the resource is made from the blueprint, and the facts of the
  // blueprint that the schema doesn't check.
  const report: string[] = [];
  const unchecked: string[] = [];
  const excluded = (path: string) =>
    !owns(mapping, path) && inScope(path, mapping.root);
  const { operations } = mapping;
  // A field is required in the schema when the resource's create call
  // refuses a request without it. Without operations, each call that creates
  // the field must refuse one.
  const createCalls = (path: string) =>
    operations
      ? [operations.create.call]
      : callList(index.get(path).createCall);
  const required = (path: string) => {
    const calls = createCalls(path);
    return (
      calls.length > 0 &&
      calls.every((call) => requiredBy(index.get(path), call))
    );
  };
  const emitter = new BlueprintEmitter(index, excluded, required);
  // The uniqueBy rules that the resource's key expresses.
  const keyedRules = new Set<object>();
  const named = new Map<string, string>();
  for (const [name, spec] of Object.entries(mapping.params ?? {})) {
    if (spec.field) named.set(spec.field, name);
  }

  // 1. Each key is a field of the identity key, or a field of the root.
  // Every identity key field is a key, and a resource per entry has a key in
  // the entry.
  const identity = callList(blueprint.identity.key);
  const keys: Key[] = [];
  for (const [name, spec] of Object.entries(mapping.key)) {
    const field = index.get(spec.field);
    if (owns(mapping, spec.field)) {
      if (mapping.root.endsWith("[]") && !required(spec.field)) {
        throw new Error(
          `${mapping.name}: the key ${name} is at ${spec.field}, which the create call accepts a request without`,
        );
      }
    } else if (!identity.includes(spec.field)) {
      throw new Error(
        `${mapping.name}: the key ${name} is at ${spec.field}, which is neither a field of the root nor of the identity key`,
      );
    }
    if (!required(spec.field)) {
      report.push(
        `${name}: required as a key, optional in the blueprint${field.default?.value !== undefined ? `, which gives the default \`${field.default.value}\`` : ""}`,
      );
    }
    keys.push({ name, path: spec.field, role: spec.role });
  }
  for (const path of identity) {
    if (!keys.some((key) => key.path === path)) {
      throw new Error(
        `${mapping.name}: no key is at ${path}, which is in the identity key`,
      );
    }
  }
  const container = mapping.root;
  if (container.endsWith("[]")) {
    const entryKeys = keys.filter((key) =>
      index.children(container).includes(key.path),
    );
    if (entryKeys.length === 0) {
      throw new Error(
        `${mapping.name}: the resource is an entry of ${container.slice(0, -2)}, but no key is a field of the entry`,
      );
    }
    // The entries' key must be a uniqueBy rule of the list, so that no two
    // entries can be the same resource.
    const list = container.slice(0, -2);
    const fields = entryKeys
      .map((key) => key.path.slice(container.length + 1))
      .sort();
    const rule = index
      .get(list)
      .uniqueBy?.find(
        (rule) =>
          JSON.stringify([...rule.fields].sort()) === JSON.stringify(fields),
      );
    if (!rule) {
      throw new Error(
        `${mapping.name}: the resource is an entry of ${list}, keyed by ${fields.join(" and ")}, but ${list} has no uniqueBy rule on these fields, so two entries can have the same key`,
      );
    }
    keyedRules.add(rule);
    report.push(
      `one resource per entry of ${list}, keyed by ${entryKeys.map((key) => key.path).join(" and ")}, which the blueprint says no two entries share`,
    );
  }

  // 2. Each field of the root is a key, the `exists` field, an expanded
  // object, a param or a computed value.
  if (mapping.exists) {
    const field = index.get(mapping.exists.field);
    if (!owns(mapping, mapping.exists.field)) {
      throw new Error(
        `${mapping.name}: exists on ${mapping.exists.field}, which the resource doesn't own`,
      );
    }
    const values = field.type === "boolean" ? ["true", "false"] : field.values;
    if (!values?.includes(mapping.exists.value)) {
      throw new Error(
        `${mapping.name}: ${mapping.exists.field} can't be ${mapping.exists.value}`,
      );
    }
    const unset = field.default?.value;
    if (unset === undefined || unset === mapping.exists.value) {
      throw new Error(
        `${mapping.name}: ${mapping.exists.field} has no default other than ${mapping.exists.value} for delete to set`,
      );
    }
    report.push(
      `exists while ${mapping.exists.field} is ${mapping.exists.value}: create sets it through ${callList(field.createCall).join(", ")}, and delete sets the default ${unset} through ${callList(field.changeCall).join(", ")}`,
    );
  }
  const expand = new Set(mapping.expand ?? []);
  const usedExpand = new Set<string>();
  const params: Param[] = [];
  const walk = (container: string) => {
    for (const path of index.children(container)) {
      if (excluded(path)) continue;
      if (keys.some((key) => key.path === path)) continue;
      if (path === mapping.exists?.field) continue;
      const field = index.get(path);
      if (expand.has(path)) {
        if (field.type !== "object") {
          throw new Error(
            `${mapping.name}: expand ${path}, which is a ${field.type}`,
          );
        }
        usedExpand.add(path);
        if (required(path)) {
          report.push(
            `${path} is expanded and Cloudflare requires it: a request sends it even when none of its fields is set`,
          );
        }
        walk(path);
        continue;
      }
      const name = named.get(path) ?? pascal(field.name);
      if (params.some((param) => param.name === name) || name in mapping.key) {
        throw new Error(`${mapping.name}: two fields make the param ${name}`);
      }
      params.push({
        name,
        path,
        field,
        propertyType: field.role === "input" ? "param" : "computed",
      });
    }
  };
  walk(container);
  for (const path of expand) {
    if (!usedExpand.has(path)) {
      throw new Error(
        `${mapping.name}: expand ${path}, which is not an object field of the root`,
      );
    }
  }
  for (const [name, spec] of Object.entries(mapping.params ?? {})) {
    const param = params.find((p) => p.name === name);
    if (!param) {
      throw new Error(
        spec.field
          ? `${mapping.name}: the param ${name} is at ${spec.field}, which is not a field of the root that the resource owns`
          : `${mapping.name}: no field makes the param ${name}`,
      );
    }
    if (spec.presence && param.propertyType !== "param") {
      throw new Error(
        `${mapping.name}: ${name} is an output field, so it can't be required`,
      );
    }
  }

  // 3. Each param that an operation sends, checked against the calls of its
  // field. Without operations, the calls are reported.
  for (const param of params) {
    const { field, path, name } = param;
    if (param.propertyType === "computed") continue;
    if (operations) {
      if (!callList(field.createCall).includes(operations.create.call)) {
        throw new Error(
          `${mapping.name}: ${operations.create.call} doesn't set ${path}, so ${name} can't be a param. Exclude it with the reason.`,
        );
      }
      const update = operations.update?.call;
      if (
        update &&
        requiredBy(field, update) &&
        !required(path) &&
        mapping.params?.[name]?.presence !== "required"
      ) {
        throw new Error(
          `${mapping.name}: ${update} refuses a request without ${path}, so ${name} must be required. Set its presence to "required" in the mapping.`,
        );
      }
      const change = callList(field.changeCall);
      if (
        change.length > 0 &&
        !(operations.update && change.includes(operations.update.call))
      ) {
        throw new Error(
          `${mapping.name}: ${path} is changed by ${change.join(", ")}, which is not the update call`,
        );
      }
    }
  }

  // 4. A param or computed value is read when its field's readCall is the
  // read call and the call returns it.
  const read = new Map<string, string>();
  for (const name of Object.keys(mapping.unread ?? {})) {
    if (!params.some((param) => param.name === name)) {
      throw new Error(`${mapping.name}: unread ${name}, which is not a param`);
    }
  }
  // A resource per entry reads the entry's fields from the list, in its api
  // module.
  if (operations && !mapping.root.endsWith("[]")) {
    const readCall = index.call(operations.read.call);
    for (const param of params) {
      if (param.name in (mapping.unread ?? {})) continue;
      if (param.field.sensitive) continue;
      if (!callList(param.field.readCall).includes(readCall.name)) continue;
      const returned = readCall.returns
        .filter(isMapped)
        .find((entry) => entry.field === param.path);
      if (returned) {
        read.set(param.name, resultPath(readCall, returned.path));
        continue;
      }
      const object = objectReturned(index, readCall, param.path);
      if (object) read.set(param.name, resultPath(readCall, object));
    }
    for (const [param, reason] of Object.entries(mapping.unread ?? {})) {
      report.push(`not read ${param}: ${reason}`);
    }
    const unread = params.filter(
      (param) =>
        !read.has(param.name) && !(param.name in (mapping.unread ?? {})),
    );
    if (unread.length > 0) {
      report.push(
        `not returned by ${operations.read.name}: ${unread.map((param) => param.name).join(", ")}`,
      );
    }
  }

  // 5. The items, in the order of the keys and then the fields.
  const items: Item[] = [];
  for (const key of keys) {
    const field = index.get(key.path);
    items.push({
      name: key.name,
      propertyType: field.role === "input" ? "param" : "computed",
      value: emitter.value(key.path),
      required: true,
      immutable: true,
      role: key.role,
      sensitive: false,
      doc: jsDocOf(field, "  "),
    });
  }
  for (const param of params) {
    const { field, path, name } = param;
    const spec = mapping.params?.[name];
    const before = emitter.sensitive.length;
    const value = emitter.value(path);
    const nestedSensitive = emitter.sensitive.slice(before);
    if (nestedSensitive.length > 0) {
      report.push(
        `${name}: sensitive, since it holds the sensitive ${nestedSensitive.join(", ")}`,
      );
    }
    if (field.requiredWhen) {
      unchecked.push(
        `${name}: optional, since the schema can't say it is required when ${describeCondition(field.requiredWhen)}`,
      );
    }
    if (spec?.presence === "required" && !required(path)) {
      report.push(
        `${name}: required by the mapping, though ${createCalls(path).join(" and ")} accepts a request without it`,
      );
    }
    let immutable = param.propertyType === "computed";
    if (param.propertyType === "param") {
      if (field.changeCall === null) {
        immutable = true;
        report.push(
          `${name}: immutable, the blueprint has no call that changes it`,
        );
      } else if (field.changeCall === undefined) {
        immutable = true;
        report.push(
          `${name}: immutable, the blueprint doesn't say whether a call changes it`,
        );
      }
    }
    items.push({
      name,
      propertyType: param.propertyType,
      value,
      required:
        param.propertyType === "param" &&
        (required(path) || spec?.presence === "required"),
      immutable,
      sensitive: field.sensitive === true || nestedSensitive.length > 0,
      doc: jsDocOf(field, "  "),
    });
  }
  const computed = params.filter((param) => param.propertyType === "computed");
  if (computed.length > 0) {
    report.push(
      `optional, since the blueprint doesn't say whether a response always has them: ${computed.map((param) => param.name).join(", ")}`,
    );
  }
  unchecked.push(...emitter.report);

  // 6. The facts of each field the resource owns, and of the fields its
  // root is inside, that the schema doesn't express.
  const owned = index.paths().filter((path) => owns(mapping, path));
  const outer =
    mapping.root === ""
      ? []
      : [
          mapping.root.replace(/\[\]$/, ""),
          ...index.ancestors(mapping.root.replace(/\[\]$/, "")),
        ];
  for (const path of [
    ...new Set([...outer.filter((p) => !owned.includes(p)), ...owned]),
  ]) {
    unchecked.push(...unexpressed(index, path, keyedRules));
  }

  // 7. Without operations, the calls that require a field of a param but
  // that the param's presence doesn't express. With operations, each
  // operation's input expresses its call's requirements, and a call that the
  // resource doesn't make doesn't affect it.
  if (!operations) {
    for (const path of owned) {
      if (keys.some((key) => key.path === path)) continue;
      if (path === mapping.exists?.field || expand.has(path)) continue;
      for (const entry of index.get(path).required ?? []) {
        if (required(path) && createCalls(path).includes(entry.call)) continue;
        unchecked.push(`${path}: required by ${entry.call}`);
      }
    }
  }

  // 8. The blueprint's steps of each operation on the fields the resource
  // owns, and the steps that its operations don't make.
  report.push(...steps(index, mapping, owned));

  const base = kebab(mapping.name);
  const header = disclaimer(blueprint);
  if (!operations) {
    report.push(
      "schema only: the mapping names no calls, so no api module is generated",
    );
    return {
      files: {
        [`${base}.schema.ts`]: header + itemsModule(mapping.name, items, []),
      },
      report,
      unchecked,
    };
  }
  const parent = parentOf(mapping, mappings, keys);
  const api =
    mapping.root === ""
      ? generateApi(mapping, index, keys, params, read, report, config)
      : generateChildApi(
          mapping,
          index,
          keys,
          params,
          read,
          report,
          config,
          parent!,
        );
  return {
    files: {
      [`${base}.schema.ts`]:
        header + itemsModule(mapping.name, items, api.inputs),
      [`${base}.api.ts`]: api.code,
      [`${base}.ts`]: classModule(mapping, keys, config, parent, report),
    },
    report,
    unchecked,
  };
}

// The comment at the top of a schema module, which names the blueprint it
// comes from and says what the schema doesn't check.
function disclaimer(blueprint: Blueprint) {
  const lines = [
    `Generated from the blueprint ${blueprint.id} at ${blueprint.version}.`,
    "The schema checks types, allowed values and required fields only. It doesn't check the other rules in the blueprint, such as constraints and refusals.",
  ];
  const wrapped = lines.flatMap((line) => wrap(line, 77));
  return `${wrapped.map((line) => `// ${line}`).join("\n")}\n\n`;
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) out.push(line);
  return out;
}

// The response path of an object field that the call returns field by
// field, such as `result.status` for `result.status.ssl` and
// `result.status.ownership`. Every field of the object must be returned
// under the same path.
function objectReturned(
  index: FieldIndex,
  call: Call,
  path: string,
): string | undefined {
  if (index.get(path).type !== "object") return undefined;
  const children = index.children(index.container(path));
  let parent: string | undefined;
  for (const child of children) {
    const entry = call.returns
      .filter(isMapped)
      .find((entry) => entry.field === child);
    const name = index.get(child).name;
    if (!entry?.path.endsWith(`.${name}`)) return undefined;
    const prefix = entry.path.slice(0, -name.length - 1);
    if (parent !== undefined && parent !== prefix) return undefined;
    parent = prefix;
  }
  return parent;
}

// The path of a response member inside the Cloudflare envelope's `result`.
function resultPath(call: Call, path: string): string {
  if (!path.startsWith("result.")) {
    throw new Error(
      `${call.name} returns ${path} outside the envelope's result`,
    );
  }
  return path.slice("result.".length);
}

const EXPRESSED = new Set([
  "name",
  "description",
  "type",
  "role",
  "fields",
  "values",
  "required",
  "requiredWhen",
  "sensitive",
  "createCall",
  "changeCall",
  "readCall",
  "notes",
]);

const REPORTED = new Set([
  "constraint",
  "default",
  "refuses",
  "uniqueBy",
  "omittedEntries",
  "unsetCall",
  "unsetRequest",
  "acceptedWhen",
  "precondition",
  "references",
  "unlisted",
  "blocks",
]);

// The id of the error that a reference without a code names, found by its
// kind and message.
function refId(index: FieldIndex, ref: ErrorRef): string {
  if (ref.code !== undefined) return errorId(ref);
  const error = index.blueprint.errors.find(
    (e) =>
      e.code === undefined && e.kind === ref.kind && e.message === ref.message,
  );
  if (!error)
    throw new Error(
      `No error has the kind ${ref.kind} and the message ${ref.message}`,
    );
  return errorId(error);
}

// The facts of a field that the schema doesn't check. A constraint and a
// default are in the doc comment, but not checked.
function unexpressed(
  index: FieldIndex,
  path: string,
  keyedRules: Set<object>,
): string[] {
  const field = index.get(path);
  const out: string[] = [];
  for (const property of Object.keys(field)) {
    if (!EXPRESSED.has(property) && !REPORTED.has(property)) {
      throw new Error(
        `${path} has the property ${property}, which the generator doesn't know`,
      );
    }
  }
  if (field.constraint)
    out.push(
      `${path}: constraint in the doc, not checked: ${field.constraint}`,
    );
  if (field.default) {
    const value =
      field.default.value !== undefined
        ? `\`${field.default.value}\``
        : field.default.assigned
          ? "chosen by the provider"
          : "left out of the read";
    out.push(
      `${path}: default in the doc, not applied: ${value}${field.default.note ? ` (${field.default.note})` : ""}`,
    );
  }
  for (const refusal of field.refuses ?? []) {
    out.push(
      `${path}: refuses ${refusal.input}${refusal.when ? ` when ${describeCondition(refusal.when)}` : ""}${refusal.calls ? ` in ${refusal.calls.join(", ")}` : ""}, with ${refId(index, refusal.error)}`,
    );
  }
  for (const rule of field.uniqueBy ?? []) {
    for (const member of rule.fields) {
      if (!index.has(`${path}[].${member}`)) {
        throw new Error(
          `${path} is unique by ${member}, which is not a field of its entries`,
        );
      }
    }
    if (keyedRules.has(rule)) continue;
    out.push(
      `${path}: refuses two entries with the same ${rule.fields.join(" and ")}${rule.error ? `, with ${refId(index, rule.error)}` : ""}`,
    );
  }
  if (field.omittedEntries) {
    const verb =
      field.omittedEntries.entries === "removed" ? "removes" : "keeps";
    out.push(`${path}: a change ${verb} the entries that it leaves out`);
  }
  if (field.unsetCall) {
    const request =
      field.unsetRequest?.value !== undefined
        ? `sends ${field.unsetRequest.value}`
        : field.unsetRequest?.omit
          ? "leaves it out"
          : "removes it";
    out.push(
      `${path}: unset by ${callList(field.unsetCall).join(", ")}, which ${request}`,
    );
  }
  if (field.acceptedWhen)
    out.push(
      `${path}: accepted only when ${describeCondition(field.acceptedWhen)}`,
    );
  if (field.precondition)
    out.push(
      `${path}: a precondition of ${field.precondition.calls.join(", ")}`,
    );
  if (field.references)
    out.push(
      `${path}: references ${field.references.resource} ${field.references.field}`,
    );
  if (field.unlisted) out.push(`${path}: not in the provider's API model`);
  if (field.blocks)
    out.push(
      `${path}: while ${field.blocks.values.join(" or ")}, blocks ${field.blocks.calls.join(", ")}`,
    );
  for (const note of field.notes) {
    out.push(`${path}${note.path ? ` ${note.path}` : ""}: ${note.behaviour}`);
  }
  return out;
}

function steps(
  index: FieldIndex,
  mapping: ResourceMapping,
  owned: string[],
): string[] {
  const calls = new Set(
    owned.flatMap((path) => {
      const field = index.get(path);
      return [
        field.createCall,
        field.changeCall,
        field.readCall,
        field.unsetCall,
      ].flatMap(callList);
    }),
  );
  const lifecycle: Record<string, OperationCall | undefined> = {
    create: mapping.operations?.create,
    update: mapping.operations?.update,
    read: mapping.operations?.read,
    delete: mapping.operations?.delete,
  };
  const out: string[] = [];
  // The blueprint's operations are those of the whole resource. A resource
  // that is part of it makes the calls of its root field, which
  // generateChildApi checks.
  if (mapping.root !== "") return out;
  for (const operation of index.blueprint.operations) {
    if (operation.name === "list") continue;
    const made = lifecycle[operation.name];
    if (mapping.operations && operation.name !== "update" && !made) {
      throw new Error(
        `${mapping.name}: no call for the ${operation.name} operation`,
      );
    }
    if (made && !operation.steps.some((step) => step.call === made.call)) {
      throw new Error(
        `${mapping.name}: ${made.call} is not a step of the blueprint's ${operation.name} operation`,
      );
    }
    for (const step of operation.steps) {
      if (made?.call === step.call) continue;
      const when = step.when ? ` (${step.when})` : "";
      if (calls.has(step.call)) {
        if (mapping.operations) {
          throw new Error(
            `${mapping.name}: the blueprint's ${operation.name} makes ${step.call}${when} for a field the resource owns, and the mapping's ${operation.name} doesn't`,
          );
        }
        out.push(`${operation.name} step on its fields: ${step.call}${when}`);
      } else if (mapping.operations) {
        out.push(
          `${operation.name} step not made, for fields the resource doesn't own: ${step.call}${when}`,
        );
      }
    }
  }
  return out;
}

function generateApi(
  mapping: ResourceMapping,
  index: FieldIndex,
  keys: Key[],
  params: Param[],
  read: Map<string, string>,
  report: string[],
  config: CodegenConfig,
) {
  const operations = mapping.operations!;
  const name = mapping.name;
  const lifecycle = [
    operations.create,
    operations.update,
    operations.read,
    operations.delete,
  ].filter((operation): operation is OperationCall => operation !== undefined);
  const keyOf = (path: string) => keys.find((key) => key.path === path);
  const paramOf = (path: string) =>
    params.find(
      (param) => param.path === path && param.propertyType === "param",
    );

  // 1. Each operation's input has a member per field that its call sends,
  // named by the field's path.
  const inputs: string[] = [];
  const sent = new Map<string, string[]>();
  for (const operation of lifecycle) {
    const call = index.call(operation.call);
    const members: string[] = [];
    const fields: string[] = [];
    for (const entry of call.sends) {
      if (!isMapped(entry)) {
        if (
          entry.in === "path" ||
          entry.in === undefined ||
          entry.in === "part"
        ) {
          throw new Error(
            `${name}: ${call.name} sends ${entry.path}, which maps to no field`,
          );
        }
        report.push(
          `${operation.name}: not sent, maps to no field: ${entry.in} ${entry.path}`,
        );
        continue;
      }
      if (entry.in === "part") {
        throw new Error(
          `${name}: ${call.name} sends a multipart body, which the generator doesn't build`,
        );
      }
      if (!keyOf(entry.field) && !paramOf(entry.field)) {
        throw new Error(
          `${name}: ${call.name} sends ${entry.field}, which is neither a key nor a param of the resource`,
        );
      }
      if (fields.includes(entry.field)) continue;
      fields.push(entry.field);
      if (entry.field.includes("[]")) {
        throw new Error(
          `${name}: ${call.name} sends ${entry.field}, a field of one entry of a list`,
        );
      }
      const field = index.get(entry.field);
      const value = new BlueprintEmitter(
        index,
        () => false,
        (path) => requiredBy(index.get(path), call.name),
      ).value(entry.field);
      const required = entry.in === "path" || requiredBy(field, call.name);
      members.push(
        `${jsDocOf(field, "  ")}  ${member(entry.field)}: ${required ? value : `v.optional(${value})`},`,
      );
    }
    sent.set(operation.name, fields);
    inputs.push(
      `export const ${operation.name}Input = v.object({\n${members.join("\n")}\n});\n\nexport type ${operation.name}Input = v.InferOutput<typeof ${operation.name}Input>;`,
    );
  }

  // 2. The requests. Read and delete send the key only.
  const entriesOf = (
    operation: OperationCall,
    source: (path: string) => string | undefined,
  ) =>
    sent.get(operation.name)!.map((path) => {
      const expression = source(path);
      if (!expression) {
        throw new Error(
          `${name}: ${operation.call} sends ${path}, which the request can't set`,
        );
      }
      return [expression, path] as const;
    });
  const createEntries = entriesOf(operations.create, (path) => {
    const key = keyOf(path);
    if (key) return `params.${key.name}`;
    return `params.${paramOf(path)!.name}`;
  });
  const updateEntries = operations.update
    ? entriesOf(operations.update, (path) => {
        const key = keyOf(path);
        if (key) return `key.${key.name}`;
        const param = paramOf(path)!;
        if (callList(param.field.changeCall).length === 0) return undefined;
        // A param left out of the config is unset with the value that the
        // blueprint gives for the update call.
        const unset = param.field.unsetRequest?.value;
        if (
          unset !== undefined &&
          callList(param.field.unsetCall).includes(operations.update!.call)
        ) {
          return `params.${param.name} ?? ${unset}`;
        }
        return `params.${param.name}`;
      })
    : [];
  const keyEntries = entriesOf(operations.read, (path) => {
    const key = keyOf(path);
    return key ? `key.${key.name}` : undefined;
  });
  const deleteEntries = entriesOf(operations.delete, (path) => {
    const key = keyOf(path);
    return key ? `key.${key.name}` : undefined;
  });
  if (JSON.stringify(deleteEntries) !== JSON.stringify(keyEntries)) {
    throw new Error(
      `${name}: ${operations.delete.call} and ${operations.read.call} send different fields`,
    );
  }

  // 3. The members of the read result that the resource reads.
  const readParams = params.filter((param) => read.has(param.name));
  const readMembers = readParams.map(
    (param) =>
      `  ${propertyKey(read.get(param.name)!)}?: ${responseType(index, param.path)} | null;`,
  );
  // An object's members can be null in a response, and a resource leaves
  // them out.
  const isObject = (param: Param) =>
    parseType(param.field.type).item === "object";
  const readEntries = readParams.map((param) => {
    const member = `output.${read.get(param.name)!.replace(/\./g, "?.")}`;
    return isObject(param)
      ? `  ${param.name}: ${member} ? withoutNulls(${member}) : undefined,`
      : `  ${param.name}: ${member} ?? undefined,`;
  });
  const usesWithoutNulls = readParams.some(isObject);

  // 4. Each operation's errors, with the mapping's action for each.
  const descriptors = lifecycle.map((operation) =>
    operationCode(mapping, index, operation, operation === operations.read),
  );

  const usesQuery = descriptors.some((code) => code.includes("${query("));
  const runtime = [
    usesQuery ? "query" : "",
    usesWithoutNulls ? "withoutNulls" : "",
    "type Operation",
  ].filter(Boolean);
  const schemaTypes = [
    ...lifecycle.map((operation) => `${operation.name}Input`),
    `${name}CreateParams`,
    `${name}Key`,
    `${name}UpdateParams`,
  ];
  const { read: readOp, create, update } = operations;
  const code = [
    `import { ${runtime.join(", ")} } from "${config.runtime}";\nimport type {\n  ${schemaTypes.join(",\n  ")},\n} from "./${kebab(name)}.schema";`,
    `export const createRequest = (\n  params: ${name}CreateParams,\n): ${create.name}Input => (${literalOf(createEntries)});`,
    update
      ? `export const updateRequest = (\n  key: ${name}Key,\n  params: ${name}UpdateParams,\n): ${update.name}Input => (${literalOf(updateEntries)});`
      : "",
    `export const keyRequest = (key: ${name}Key) => (${literalOf(keyEntries)});`,
    `/** The members of the ${readOp.name} result that the resource reads. */\nexport type ${readOp.name}Output = {\n${readMembers.join("\n")}\n};`,
    `export const readParams = (output: ${readOp.name}Output) => ({\n${readEntries.join("\n")}\n});`,
    ...descriptors,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { inputs, code: `${code}\n` };
}

// The operation's descriptor, with the mapping's action for each error of
// its call. The read must treat the call's not-found error as not found.
function operationCode(
  mapping: ResourceMapping,
  index: FieldIndex,
  operation: OperationCall,
  isRead: boolean,
): string {
  const name = mapping.name;
  const call = index.call(operation.call);
  const errors = index.errorsOf(call.name);
  const actions = mapping.errors?.[operation.name] ?? {};
  const everyCall = mapping.everyCall ?? {};
  const ids = errors.map(errorId);
  if (new Set(ids).size !== ids.length) {
    throw new Error(`${name}: two errors of ${call.name} have the same id`);
  }
  // An error of every call takes the operation's action, or else the
  // everyCall action.
  const chosenFor = (error: (typeof errors)[number]) =>
    actions[errorId(error)] ??
    (error.calls ? undefined : everyCall[errorId(error)]);
  const missing = errors.filter((error) => chosenFor(error) === undefined);
  if (missing.length > 0) {
    throw new Error(
      `${name}: the mapping has no action for these errors of ${operation.name}: ${missing.map(errorId).join(", ")}`,
    );
  }
  for (const id of Object.keys(actions)) {
    const error = errors.find((e) => errorId(e) === id);
    if (!error) throw new Error(`${name}: ${call.name} has no error ${id}`);
  }
  for (const id of Object.keys(everyCall)) {
    if (!index.blueprint.errors.some((e) => !e.calls && errorId(e) === id)) {
      throw new Error(
        `${name}: everyCall decides ${id}, which is not an error of every call`,
      );
    }
  }
  // A resource can't exist without the parent that a field of its identity
  // key refers to, so the error for a missing parent also means not found.
  const notFoundIds = new Set<string>();
  if (call.notFound?.error) notFoundIds.add(errorId(call.notFound.error));
  for (const path of callList(index.blueprint.identity.key)) {
    const parentMissing = index.get(path).references?.whenMissing?.error;
    if (parentMissing) notFoundIds.add(errorId(parentMissing));
  }
  for (const error of errors) {
    const chosen = chosenFor(error)!;
    const isNotFound = notFoundIds.has(errorId(error));
    if (chosen === "notFound" && !isNotFound) {
      throw new Error(
        `${name}: ${call.name} doesn't return ${errorId(error)} for a resource that doesn't exist`,
      );
    }
    if (isRead && isNotFound && chosen !== "notFound") {
      throw new Error(
        `${name}: the read must treat ${errorId(error)} as not found`,
      );
    }
  }
  const entries = errors.map((error) => {
    const chosen = chosenFor(error)!;
    const matchers = [matcher(error, errors)];
    // A server error can have taken effect, unless the blueprint says it
    // can't. Only then does the runtime apply the action to it.
    const notApplied =
      (error.status ?? 0) >= 500 && error.callMayHaveApplied?.value === false
        ? ", notApplied: true"
        : "";
    return `    { tag: ${JSON.stringify(errorId(error))}, matchers: ${JSON.stringify(matchers)}, action: ${action(chosen as ErrorAction)}${notApplied} },`;
  });
  return descriptor(operation, call, isRead, entries);
}

type Item = {
  name: string;
  propertyType: "param" | "computed";
  value: string;
  required: boolean;
  immutable: boolean;
  role?: "primaryKey" | "secondaryKey";
  sensitive: boolean;
  doc: string;
};

/**
 * The schema module: the declarations, the schema items, and the key,
 * params and read result types.
 */
function itemsModule(
  name: string,
  items: Item[],
  declarations: string[],
): string {
  const itemCode = items.map((item) => {
    const flags = [
      `propertyType: "${item.propertyType}"`,
      `presence: "${item.required ? "required" : "optional"}"`,
      item.immutable && item.propertyType === "param" ? "immutable: true" : "",
      item.role ? `${item.role}: true` : "",
      item.sensitive ? "sensitive: true" : "",
      `value: ${item.value}`,
    ].filter(Boolean);
    return `${item.doc}  ${item.name}: {\n    ${flags.join(",\n    ")},\n  },`;
  });

  const itemsName = `${lowerFirst(name)}Items`;
  const valueOf = (item: Item) =>
    `v.InferOutput<(typeof ${itemsName})["${item.name}"]["value"]>`;
  const typeMembers = (list: Item[]) =>
    list
      .map(
        (item) =>
          `  ${item.name}${item.required ? "" : "?"}: ${valueOf(item)};`,
      )
      .join("\n");
  const keys = items.filter((item) => item.role);
  const params = items.filter((item) => item.propertyType === "param");
  const mutable = params.filter((item) => !item.immutable);
  const computed = items.filter(
    (item) => item.propertyType === "computed" && !item.role,
  );

  const code = [
    `import * as v from "valibot";`,
    ...declarations.filter(Boolean),
    `export const ${itemsName} = {\n${itemCode.join("\n")}\n} as const;`,
    `export type ${name}Key = {\n${typeMembers(keys)}\n};`,
    `export type ${name}CreateParams = {\n${typeMembers(params)}\n};`,
    `export type ${name}UpdateParams = {\n${typeMembers(mutable)}\n};`,
    `export type ${name}ReadResult = {\n${typeMembers(computed)}\n};`,
  ].join("\n\n");

  return `${code}\n`;
}

// The resource that a resource is part of: the one that owns the key fields
// outside the resource's root. A resource whose root is the whole blueprint
// has none.
function parentOf(
  mapping: ResourceMapping,
  mappings: ResourceMapping[],
  keys: Key[],
): { mapping: ResourceMapping; keys: Map<string, string> } | undefined {
  if (mapping.root === "") return undefined;
  const outside = keys.filter((key) => !owns(mapping, key.path));
  const parent = mappings.find(
    (other) =>
      other.root === "" && outside.every((key) => owns(other, key.path)),
  );
  if (!parent) {
    throw new Error(
      `${mapping.name}: no resource with the root "" owns the keys ${outside.map((key) => key.path).join(", ")}, so there is no resource for it to be part of`,
    );
  }
  const names = new Map<string, string>();
  for (const key of outside) {
    const name = Object.entries(parent.key).find(
      ([, spec]) => spec.field === key.path,
    )?.[0];
    if (!name) {
      throw new Error(
        `${mapping.name}: ${parent.name} has no key at ${key.path}, so the key ${key.name} can't come from it`,
      );
    }
    names.set(key.name, name);
  }
  return { mapping: parent, keys: names };
}

// The code of a field's value in a request, from the field's type.
function valueLiteral(field: Field, value: string): string {
  return field.type === "boolean" ? value : JSON.stringify(value);
}

// The member of a call's result that returns a field.
function returnedMember(call: Call, path: string): string {
  const returned = call.returns
    .filter(isMapped)
    .find((entry) => entry.field === path);
  if (!returned) throw new Error(`${call.name} doesn't return ${path}`);
  return resultPath(call, returned.path);
}

/**
 * The api module of a resource that is part of a field of another resource.
 * A resource per entry of a list reads the whole list, and writes it back
 * with its entry added, replaced or removed. A resource that exists while a
 * field has a value sets the field to that value on create, and to its
 * default on delete.
 */
function generateChildApi(
  mapping: ResourceMapping,
  index: FieldIndex,
  keys: Key[],
  params: Param[],
  read: Map<string, string>,
  report: string[],
  config: CodegenConfig,
  parent: { mapping: ResourceMapping },
) {
  const operations = mapping.operations!;
  const name = mapping.name;
  const perEntry = mapping.root.endsWith("[]");
  if (!perEntry && !mapping.exists) {
    throw new Error(
      `${name}: the resource is part of ${mapping.root}, so it needs a root that ends in [] or an exists field`,
    );
  }
  const target = perEntry ? mapping.root.slice(0, -2) : mapping.exists!.field;
  const field = index.get(target);
  const writes = [
    operations.create,
    operations.update,
    operations.delete,
  ].filter((operation): operation is OperationCall => operation !== undefined);
  const changes = [
    ...callList(field.createCall),
    ...callList(field.changeCall),
  ];
  for (const operation of writes) {
    if (!changes.includes(operation.call)) {
      throw new Error(
        `${name}: ${operation.name} sends ${operation.call}, which doesn't set ${target}`,
      );
    }
  }
  if (!callList(field.readCall).includes(operations.read.call)) {
    throw new Error(`${name}: ${operations.read.call} doesn't read ${target}`);
  }
  if (perEntry) {
    if (new Set(writes.map((operation) => operation.call)).size > 1) {
      throw new Error(
        `${name}: create, update and delete must send the same call, which writes the whole list`,
      );
    }
    if (field.omittedEntries?.entries !== "removed") {
      throw new Error(
        `${name}: each write sends the whole of ${target}, so the call must remove the entries that it leaves out, and the blueprint doesn't say it does`,
      );
    }
    report.push(
      `create, update and delete read ${target} with ${operations.read.name}, and write it back with the entry added, replaced or removed. Entries of other resources are written back as the read returned them, and a change made elsewhere between the read and the write is lost`,
    );
  }
  report.push(
    `part of ${parent.mapping.name}, which it depends on and blocks the delete of: ${parent.mapping.name} created again doesn't have it`,
  );
  const keyOf = (path: string) => keys.find((key) => key.path === path);
  const lifecycle = [
    operations.create,
    operations.update,
    operations.read,
    operations.delete,
  ]
    .filter((operation): operation is OperationCall => operation !== undefined)
    .filter(
      (operation, i, all) =>
        all.findIndex((other) => other.name === operation.name) === i,
    );

  // 1. Each operation's input has a member per key that its call sends, and
  // a member for the field that the resource is part of.
  const inputs: string[] = [];
  const sent = new Map<string, string[]>();
  for (const operation of lifecycle) {
    const call = index.call(operation.call);
    const members: string[] = [];
    const fields: string[] = [];
    for (const entry of call.sends) {
      if (!isMapped(entry)) {
        if (entry.in === "path" || entry.in === undefined) {
          throw new Error(
            `${name}: ${call.name} sends ${entry.path}, which maps to no field`,
          );
        }
        report.push(
          `${operation.name}: not sent, maps to no field: ${entry.in} ${entry.path}`,
        );
        continue;
      }
      if (fields.includes(entry.field)) continue;
      fields.push(entry.field);
      let value: string;
      if (keyOf(entry.field)) {
        value = new BlueprintEmitter(
          index,
          () => false,
          (path) => requiredBy(index.get(path), call.name),
        ).value(entry.field);
      } else if (entry.field === target) {
        // The entries of other resources are sent back as the read returned
        // them, so the list's entries aren't typed.
        value = perEntry
          ? "v.array(v.unknown())"
          : `v.${field.type === "boolean" ? "boolean()" : "string()"}`;
      } else {
        throw new Error(
          `${name}: ${call.name} sends ${entry.field}, which is neither a key nor ${target}`,
        );
      }
      const doc = jsDocOf(index.get(entry.field), "  ");
      members.push(`${doc}  ${member(entry.field)}: ${value},`);
    }
    sent.set(operation.name, fields);
    inputs.push(
      `export const ${operation.name}Input = v.object({\n${members.join("\n")}\n});\n\nexport type ${operation.name}Input = v.InferOutput<typeof ${operation.name}Input>;`,
    );
  }

  // 2. The requests. Every call sends the key, and a write sends the field.
  const requestOf = (operation: OperationCall, value: string) =>
    literalOf(
      sent.get(operation.name)!.map((path) => {
        const key = keyOf(path);
        return [key ? `key.${key.name}` : value, path] as const;
      }),
    );
  const keyFields = sent.get(operations.read.name)!;
  for (const path of keyFields) {
    if (!keyOf(path)) {
      throw new Error(
        `${name}: ${operations.read.call} sends ${path}, which is not a key`,
      );
    }
  }
  const code: string[] = [
    `export const keyRequest = (key: ${name}Key) => (${requestOf(operations.read, "")});`,
    `export const keyOf = (params: ${name}CreateParams): ${name}Key => ({\n${keys.map((key) => `  ${key.name}: params.${key.name},`).join("\n")}\n});`,
  ];
  const readCall = index.call(operations.read.call);
  const readName = operations.read.name;
  if (perEntry) {
    const container = mapping.root;
    const relative = (path: string) => path.slice(container.length + 1);
    const optional = (path: string) => relative(path).replace(/\./g, "?.");
    const entryKeys = keys.filter((key) => owns(mapping, key.path));
    code.push(
      `export const writeRequest = (\n  key: ${name}Key,\n  entries: unknown[],\n): ${operations.create.name}Input => (${requestOf(operations.create, "entries")});`,
    );
    const listMember = returnedMember(readCall, target);
    if (listMember.includes(".")) {
      throw new Error(
        `${name}: ${readCall.name} returns ${target} at ${listMember}, inside an object, which the generator doesn't read`,
      );
    }
    code.push(
      `/** The members of the ${readName} result that the resource reads. */\nexport type ${readName}Output = {\n  ${propertyKey(listMember)}?: ${responseType(index, target)} | null;\n};`,
      `export type ${name}Entry = NonNullable<${readName}Output[${JSON.stringify(listMember)}]>[number];`,
      `export const entriesOf = (output: ${readName}Output): ${name}Entry[] =>\n  output.${listMember} ?? [];`,
      `export const isEntry = (entry: ${name}Entry, key: ${name}Key) =>\n  ${entryKeys.map((key) => `entry.${optional(key.path)} === key.${key.name}`).join(" &&\n  ")};`,
    );
    const inputParams = params.filter(
      (param) => param.propertyType === "param",
    );
    code.push(
      `export const toEntry = (params: ${name}CreateParams) => (${literal([
        ...entryKeys.map(
          (key) => [`params.${key.name}`, relative(key.path)] as const,
        ),
        ...inputParams.map(
          (param) => [`params.${param.name}`, relative(param.path)] as const,
        ),
      ])});`,
    );
    const readable = params.filter(
      (param) =>
        !(param.name in (mapping.unread ?? {})) &&
        !param.field.sensitive &&
        callList(param.field.readCall).includes(readCall.name),
    );
    const unread = params.filter((param) => !readable.includes(param));
    if (unread.length > 0) {
      report.push(
        `not read from the entry: ${unread.map((param) => param.name).join(", ")}`,
      );
    }
    // The read result isn't checked against the schema, so a member that
    // the response has as null is read as undefined.
    code.push(
      `export const fromEntry = (entry: ${name}Entry) => ({\n${readable.map((param) => `  ${param.name}: entry.${optional(param.path)} ?? undefined,`).join("\n")}\n}) as Omit<${name}CreateParams, keyof ${name}Key>;`,
    );
  } else {
    const exists = mapping.exists!;
    const value = valueLiteral(field, exists.value);
    const unset = valueLiteral(field, field.default!.value!);
    code.push(
      `export const createRequest = (key: ${name}Key): ${operations.create.name}Input => (${requestOf(operations.create, value)});`,
      `export const deleteRequest = (key: ${name}Key): ${operations.delete.name}Input => (${requestOf(operations.delete, unset)});`,
    );
    const existsMember = returnedMember(readCall, target);
    const readParams = params.filter((param) => read.has(param.name));
    code.push(
      `/** The members of the ${readName} result that the resource reads. */\nexport type ${readName}Output = {\n  ${propertyKey(existsMember)}?: ${responseType(index, target)} | null;\n${readParams.map((param) => `  ${propertyKey(read.get(param.name)!)}?: ${responseType(index, param.path)} | null;`).join("\n")}\n};`,
      `export const exists = (output: ${readName}Output) =>\n  output.${existsMember.replace(/\./g, "?.")} === ${value};`,
      `export const readParams = (output: ${readName}Output) => ({\n${readParams.map((param) => `  ${param.name}: output.${read.get(param.name)!.replace(/\./g, "?.")} ?? undefined,`).join("\n")}\n});`,
    );
  }

  // 3. Each operation's errors, with the mapping's action for each.
  const descriptors = lifecycle.map((operation) =>
    operationCode(mapping, index, operation, operation.name === readName),
  );
  const usesQuery = descriptors.some((code) => code.includes("${query("));
  const runtime = [usesQuery ? "query" : "", "type Operation"].filter(Boolean);
  const schemaTypes = [
    ...lifecycle.map((operation) => `${operation.name}Input`),
    `${name}CreateParams`,
    `${name}Key`,
  ];
  const module = [
    `import { ${runtime.join(", ")} } from "${config.runtime}";\nimport type {\n  ${schemaTypes.join(",\n  ")},\n} from "./${kebab(name)}.schema";`,
    ...code,
    ...descriptors,
  ].join("\n\n");
  return { inputs, code: `${module}\n` };
}

/**
 * The class module of a resource, whose operations send the requests of its
 * api module.
 */
function classModule(
  mapping: ResourceMapping,
  keys: Key[],
  config: CodegenConfig,
  parent: { mapping: ResourceMapping; keys: Map<string, string> } | undefined,
  report: string[],
): string {
  const operations = mapping.operations!;
  const name = mapping.name;
  const local = lowerFirst(name);
  const op = (operation: OperationCall) => `api.${lowerFirst(operation.name)}`;
  const derive = Object.entries(mapping.derive ?? {});
  for (const [param] of derive) {
    if (!keys.some((key) => key.name === param)) {
      throw new Error(`${name}: derive ${param}, which is not a key`);
    }
  }
  const runtime = new Set([
    "send",
    "sendCreate",
    ...derive.map(([, fn]) => fn),
  ]);
  const imports = [
    `import { resource, ResourceNotFoundError } from "@notation/resource";`,
    `import { ${[...runtime].sort().join(", ")} } from "${config.runtime}";`,
    parent
      ? `import { ${parent.mapping.name}, type ${parent.mapping.name}Instance } from "./${kebab(parent.mapping.name)}";`
      : "",
    `import * as api from "./${kebab(name)}.api";`,
    `import {\n  ${local}Items,\n  type ${name}CreateParams,\n  type ${name}Key,\n  type ${name}ReadResult,\n  type ${name}UpdateParams,\n} from "./${kebab(name)}.schema";`,
  ].filter(Boolean);

  let body: string[];
  if (mapping.root === "") {
    body = [
      `create: async (params) => {\n    await sendCreate(${op(operations.create)}, api.createRequest(params));\n  },`,
      `read: async (key) => {\n    const output = await send(${op(operations.read)}, api.keyRequest(key));\n    if (!output) throw new ResourceNotFoundError("${name} was not found");\n    return { ...key, ...api.readParams(output) };\n  },`,
      operations.update
        ? `update: async (key, _patch, params) => {\n    await send(${op(operations.update)}, api.updateRequest(key, params));\n  },`
        : "",
      `delete: async (key) => {\n    await send(${op(operations.delete)}, api.keyRequest(key));\n  },`,
    ];
  } else if (mapping.root.endsWith("[]")) {
    const parentName = parent!.mapping.name;
    const missing = `throw new Error(\`The ${parentName} of the ${name} \${JSON.stringify(key)} doesn't exist.\`);`;
    body = [
      `// Checks first, so that an existing entry isn't taken as this create's.\n  create: async (params) => {\n    const key = api.keyOf(params);\n    const output = await send(${op(operations.read)}, api.keyRequest(key));\n    if (!output) ${missing}\n    const entries = api.entriesOf(output);\n    if (entries.some((entry) => api.isEntry(entry, key))) {\n      throw new Error(\`The ${parentName} already has the ${name} \${JSON.stringify(key)}. Give it another key, or delete the existing one and deploy again.\`);\n    }\n    await sendCreate(${op(operations.create)}, api.writeRequest(key, [...entries, api.toEntry(params)]));\n  },`,
      `read: async (key) => {\n    const output = await send(${op(operations.read)}, api.keyRequest(key));\n    const entry = output && api.entriesOf(output).find((entry) => api.isEntry(entry, key));\n    if (!entry) throw new ResourceNotFoundError("${name} was not found");\n    return { ...key, ...api.fromEntry(entry) };\n  },`,
      operations.update
        ? `update: async (key, _patch, params) => {\n    const output = await send(${op(operations.read)}, api.keyRequest(key));\n    if (!output) ${missing}\n    const entries = api.entriesOf(output);\n    const entry = api.toEntry({ ...params, ...key });\n    await send(${op(operations.update)}, api.writeRequest(key, entries.some((other) => api.isEntry(other, key)) ? entries.map((other) => (api.isEntry(other, key) ? entry : other)) : [...entries, entry]));\n  },`
        : "",
      `delete: async (key) => {\n    const output = await send(${op(operations.read)}, api.keyRequest(key));\n    const entries = output ? api.entriesOf(output) : [];\n    if (!entries.some((entry) => api.isEntry(entry, key))) return;\n    await send(${op(operations.delete)}, api.writeRequest(key, entries.filter((entry) => !api.isEntry(entry, key))));\n  },`,
    ];
  } else {
    if (operations.update) {
      throw new Error(
        `${name}: a resource that exists while ${mapping.exists!.field} is ${mapping.exists!.value} has no update`,
      );
    }
    body = [
      `create: async (params) => {\n    await sendCreate(${op(operations.create)}, api.createRequest(api.keyOf(params)));\n  },`,
      `read: async (key) => {\n    const output = await send(${op(operations.read)}, api.keyRequest(key));\n    if (!output || !api.exists(output)) throw new ResourceNotFoundError("${name} was not found");\n    return { ...key, ...api.readParams(output) };\n  },`,
      `delete: async (key) => {\n    await send(${op(operations.delete)}, api.deleteRequest(key));\n  },`,
    ];
  }
  if (derive.length > 0) {
    body.push(
      `deriveParams: () => ({ ${derive.map(([param, fn]) => `${param}: ${fn}()`).join(", ")} }),`,
    );
    report.push(
      `derived from the runtime: ${derive.map(([param, fn]) => `${param} by ${fn}()`).join(", ")}`,
    );
  }
  let chain = "";
  if (parent) {
    const dependency = lowerFirst(parent.mapping.name);
    chain = `\n  .requireDependencies<{ ${dependency}: ${parent.mapping.name}Instance }>()\n  .deriveParams(async ({ deps }) => ({\n${[...parent.keys].map(([own, theirs]) => `    ${own}: deps.${dependency}.output.${theirs},`).join("\n")}\n  }))`;
    report.push(
      `derived from the dependency ${dependency}: ${[...parent.keys].map(([own, theirs]) => `${own} from ${theirs}`).join(", ")}`,
    );
  }
  const meta = [
    `type: ${JSON.stringify(mapping.type)}`,
    `provider: ${JSON.stringify(config.provider)}`,
    parent ? `blocksDeleteOf: [${parent.mapping.name}.type]` : "",
  ].filter(Boolean);
  const code = [
    imports.join("\n"),
    `export type ${name}Schema = {\n  Key: ${name}Key;\n  CreateParams: ${name}CreateParams;\n  UpdateParams: ${name}UpdateParams;\n  ReadResult: ${name}ReadResult;\n};`,
    `const ${local} = resource<${name}Schema>({ ${meta.join(", ")} });`,
    `export const ${name} = ${local}\n  .defineSchema(${local}Items)\n  .defineOperations({\n  ${body.filter(Boolean).join("\n\n  ")}\n  })${chain};`,
    `export type ${name}Instance = InstanceType<typeof ${name}>;`,
  ];
  return `${code.join("\n\n")}\n`;
}
