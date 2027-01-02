import {
  FieldIndex,
  isMapped,
  isRequiredBy,
  namesCall,
  parseType,
  type Blueprint,
  type Call,
  type CallRef,
  type Field,
} from "./blueprint.ts";
import { kebab } from "./code.ts";
import type { Decisions } from "./decisions.ts";

/**
 * How a call holds tags: as a map of values by key, or as a list of objects
 * whose members have the given names, such as `Key` and `Value`.
 */
export type TagShape = { key: string; value: string } | "map";

/**
 * A call about tags. `target` is the request path of the tagged resource. `arn`
 * is set if the call can take the ARN too, next to the name at `target`.
 */
type TagCall = { call: Call; target: string; arn?: string };

/** An ARN that the module builds, because no read returns it. */
export type BuiltArn = {
  /** Such as `arn:{partition}:glue:{region}:{account}:job/{Name}`. */
  template: string;

  /** The key fields that the template names. */
  fields: string[];
};

/**
 * The calls that read and change the tags of an AWS resource, when the calls
 * that create, read and update the resource don't do all of that themselves.
 */
export type TagPlan = {
  /** The path of the resource's tags field, such as `Tags`. */
  path: string;

  /** The field whose value the calls take to find the resource, such as `Arn`. */
  target: string | BuiltArn;

  /** The field with the ARN, if the calls take it next to the target's name. */
  targetArn?: string;

  /** The path of the tags in the create's request. */
  create: { path: string; shape: TagShape; resourceType?: string };

  /** Undefined if the resource's own read returns the tags. */
  list?: TagCall & {
    tags: string;
    shape: TagShape;

    /** The paths that take and return the token of the next page. */
    page?: { sent: string; returned: string };
  };
  tag: TagCall & { tags: string; shape: TagShape };

  /** `member` is set if the call takes objects in place of bare keys. */
  untag: TagCall & { keys: string; member?: string };

  /** The names of these calls. */
  calls: Set<string>;

  /**
   * Set if an update of other fields might remove the tags. Deploy then sets
   * them again after the update.
   */
  restore?: boolean;
};

const TAGS = /^\w*tags?(list|set)?$/i;
const KEYS = /^((\w*tag)?keys?(list)?|tagstoremove)$/i;

// What a read can take besides the resource. Each has no effect on which
// resource the read finds when a request leaves it out.
const READ_OPTIONS =
  /^(max(results|records|items)|limit|page_?size|per_page|order|direction|nexttoken|marker|nextmarker|dryrun|filters|locale|acceptlanguage)$/i;

/**
 * True if a read of the whole resource can leave out the path, such as the size
 * of a page.
 */
export function isReadOption(call: Call, path: string): boolean {
  const root = path.split(/[.[]/)[0]!;
  return (
    (READ_OPTIONS.test(root) || root === pageOf(call)?.sent) &&
    !call.sends.some(
      (entry) =>
        entry.path === root &&
        (isMapped(entry) || ("required" in entry && entry.required)),
    )
  );
}

/** True if the field holds tags, as a map or as a list of keys and values. */
export function tagShape(field: Field): TagShape | undefined {
  if (field.sensitive) return undefined;
  // Some fields are an object whose only member is the tags, such as
  // `Tagging.Tags`.
  if (field.type === "object" && /tag/i.test(field.name)) {
    return field.fields?.length === 1 ? tagShape(field.fields[0]!) : undefined;
  }
  if (!TAGS.test(field.name)) return undefined;
  if (field.type === "map<string, string>") return "map";
  if (field.type !== "list<object>") return undefined;
  const names = field.fields?.map((member) => member.name) ?? [];
  const key = names.find((name) => /^(tag)?key$/i.test(name));
  const value = names.find((name) => /^(tag)?value$/i.test(name));
  // Another input in an entry, such as Auto Scaling's `PropagateAtLaunch`, would
  // be lost if the resource took its tags as keys and values. An ARN in an
  // entry is that of the tagged resource.
  const others = field.fields?.some(
    (member) =>
      member.role !== "output" &&
      ![key, value, "ResourceArn"].includes(member.name),
  );
  return key && value && !others ? { key, value } : undefined;
}

/** Returns the field that the tags of an AWS resource are in, if it has tags. */
export function tagsField(blueprint: Blueprint): Field | undefined {
  if (blueprint.provider !== "AWS") return undefined;
  const fields = blueprint.fields.filter(
    (entry) => entry.role === "input" && tagShape(entry),
  );
  // Another field can hold the tags of something that the resource makes, such
  // as `AllocationResourceTags` of an EC2 IPAM pool.
  return (
    fields.find((entry) => /^tag(s|list|set|ging)$/i.test(entry.name)) ??
    fields[0]
  );
}

/**
 * Finds the calls that manage a resource's tags. Returns undefined if the
 * resource has no tags, if its own update changes them, or if the blueprints
 * don't record a call that replaces them. Throws if they record the calls but
 * not how to make them.
 */
export function tagPlan(
  blueprint: Blueprint,
  related: Map<string, Blueprint>,
  spec: Decisions,
  calls: { create: Call; read: Call; update?: Call },
  keys: string[],
): TagPlan | undefined {
  const field = tagsField(blueprint);
  if (!field || spec.tags === false) return undefined;
  const fail = (reason: string): never => {
    throw new Error(`${blueprint.id}: ${field.name} ${reason}.`);
  };
  const updatedBy = field.updatedBy ?? [];
  if (calls.update && namesCall(field.updatedBy, calls.update.name)) {
    return undefined;
  }

  const sources: Blueprint[] = [blueprint];
  for (const id of [
    field.subResource?.blueprintId,
    ...updatedBy.map((ref) =>
      typeof ref === "string" ? undefined : ref.blueprintId,
    ),
  ]) {
    const source = id === undefined ? undefined : related.get(id);
    if (!source || sources.includes(source)) continue;
    // Each service has its own client, and the module has only one.
    if (source.service === blueprint.service) sources.push(source);
  }

  // Some resources don't link to the calls that tag every resource of the
  // service. Their target still has to be certain, as `targetField` checks.
  if (sources.length === 1) {
    for (const source of related.values()) {
      if (source !== blueprint && /\/([\w-]+-)?tags?$/.test(source.id)) {
        sources.push(source);
      }
    }
  }

  const find = <T>(
    names: RegExp,
    refs: CallRef[],
    parse: (source: Blueprint, call: Call) => T | undefined,
  ) => {
    const known = new Set(
      refs.map((ref) => (typeof ref === "string" ? ref : ref.call)),
    );
    for (const source of sources) {
      const candidates = source.calls
        .filter((call) => names.test(call.name))
        .sort((a, b) => Number(known.has(b.name)) - Number(known.has(a.name)));
      for (const call of candidates) {
        const parsed = parse(source, call);
        if (parsed) return { source, ...parsed };
      }
    }
  };

  const tag = find(
    /^(Tag[A-Z]|AddTags|CreateTags$)/,
    updatedBy,
    (source, call) => {
      const tags = tagsAt(source, call.sends, tagShape(field)!);
      const target = tags && targetOf(source, call, tags.path);
      return target && !/[.[]/.test(tags.path)
        ? { call, ...target, tags: tags.path, shape: tags.shape }
        : undefined;
    },
  );
  const untag = find(
    /^(Untag[A-Z]|RemoveTags|DeleteTags$)/,
    updatedBy,
    (source, call) => {
      const keys = keysAt(call);
      const target = keys && targetOf(source, call, keys.keys);
      return target && { call, ...target, ...keys };
    },
  );
  if (!tag || !untag) return undefined;

  const readReturns = calls.read.returns.some(
    (entry) => isMapped(entry) && entry.field.split(/[.[]/)[0] === field.name,
  );
  const list = readReturns
    ? undefined
    : find(
        /^(List|Get|Describe)\w*Tags/,
        field.returnedBy ?? [],
        (source, call) => {
          const tags = tagsAt(source, call.returns, tagShape(field)!);
          const target = tags && targetOf(source, call);
          if (!target || target.arn) return undefined;
          const page = pageOf(call);
          if (page === null) return undefined;
          return {
            call,
            ...target,
            tags: tags.path,
            shape: tags.shape,
            page,
          };
        },
      );
  if (!readReturns && !list) fail("has no call that reads it");

  const returned = (path: string) =>
    calls.read.returns.some((entry) => isMapped(entry) && entry.field === path);
  const choice = spec.tags || undefined;
  let target: TagPlan["target"] | undefined;
  let targetArn: string | undefined;
  if (tag.arn || untag.arn) {
    // A name can also be that of another kind of resource, so the calls get the
    // ARN too, from the same read as the resource.
    const names = linkedFields(blueprint, field, tag);
    if (
      choice?.arn ||
      choice?.resource ||
      !tag.arn ||
      !untag.arn ||
      !readReturns ||
      !names ||
      keys.length !== 1 ||
      names.target !== keys[0] ||
      !returned(names.arn)
    ) {
      fail(
        `can be changed by ${tag.call.name}, which takes a name and an ARN, but the blueprint doesn't say that the read returns both for this resource alone. Set tags to false`,
      );
    }
    target = names!.target;
    targetArn = names!.arn;
  } else if (choice?.arn) {
    if (choice.resource) fail("needs tags.resource or tags.arn, not both");
    const own = targetField(blueprint, field, tag, {
      ...spec,
      tags: undefined,
    });
    if (own && (keys.includes(own) || returned(own))) {
      fail(`needs no tags.arn, because the read returns ${own}`);
    }
    target = builtArn(blueprint, keys, choice, [tag, untag, list], fail);
  } else {
    if (choice?.arnEvidence) fail("needs tags.arn for tags.arnEvidence");
    target = targetField(blueprint, field, tag, spec);
    if (!target) {
      return fail(
        `can be changed by ${tag.call.name}, but the blueprint doesn't say which field it takes. Set tags.resource to the field with the ${tag.target} of the resource. ${arnAdvice(blueprint, tag)}`,
      );
    }
    if (
      !choice?.resource &&
      !keys.includes(target) &&
      !returned(target) &&
      /arn/i.test(target)
    ) {
      fail(
        `can be changed by ${tag.call.name}, but ${calls.read.name} doesn't return ${target}. ${arnAdvice(blueprint, tag)}`,
      );
    }
  }
  const create = createTags(blueprint, field, calls.create, spec);
  if (!create) {
    return fail(
      calls.create.sends.some((entry) =>
        entry.path.startsWith("TagSpecifications"),
      )
        ? "needs the resource type to set it on create. Set tags.resourceType"
        : "cannot be set on create",
    );
  }
  return {
    path: field.name,
    target: target!,
    targetArn,
    create,
    list,
    tag,
    untag,
    calls: new Set(
      [tag, untag, list].flatMap((entry) => (entry ? [entry.call.name] : [])),
    ),
  };
}

function createTags(
  blueprint: Blueprint,
  field: Field,
  create: Call,
  spec: Decisions,
): TagPlan["create"] | undefined {
  const shape = tagShape(field)!;
  const sent = create.sends.find(
    (entry) => isMapped(entry) && entry.field.split(/[.[]/)[0] === field.name,
  );
  if (sent) {
    const path = sent.path.split("[]")[0]!;
    return path.includes(".") || path.includes("[")
      ? undefined
      : { path, shape };
  }
  const byType = create.sends.find(
    (entry) => entry.path === "TagSpecifications[].ResourceType",
  );
  if (!byType) return undefined;
  const types: readonly string[] = ("values" in byType && byType.values) || [];
  const resourceType =
    (spec.tags || undefined)?.resourceType ?? kebab(blueprint.name);
  // Some types lack a dash, such as `natgateway`.
  const type = types.find(
    (type) => type.replace(/-/g, "") === resourceType.replace(/-/g, ""),
  );
  return type
    ? { path: "TagSpecifications", shape, resourceType: type }
    : undefined;
}

// Finds the tags among the paths of a request or a response. The blueprint can
// map the tags, their members or neither, so the shape comes from whichever
// field of the blueprint has the tags. A response can have the tags inside an
// object, as WAF has, or inside the one entry of a list for the one resource of
// the request, as Elastic Load Balancing has.
function tagsAt(
  source: Blueprint,
  entries: readonly { path: string; type?: string }[],
  /** The shape in the resource's blueprint, which the same service uses. */
  fallback: TagShape,
): { path: string; shape: TagShape } | undefined {
  const roots = new Set(
    entries.flatMap(
      ({ path }) =>
        /^((?:\w+(?:\[\])?\.)?\w*tags?(?:list|set|toadd)?)(?=$|[.[])/i.exec(
          path,
        )?.[1] ?? [],
    ),
  );
  const [path] = [...roots];
  if (roots.size !== 1 || path === undefined) return undefined;
  const member = (name: RegExp) =>
    entries
      .map((entry) => entry.path)
      .filter((entry) => entry.startsWith(`${path}[].`))
      .map((entry) => entry.slice(path.length + 3))
      .find((entry) => name.test(entry));
  const at = path.replace("[]", "[0]");
  const key = member(/^(tag)?key$/i);
  const value = member(/^(tag)?value$/i);
  if (key && value) return { path: at, shape: { key, value } };
  // Such as CloudFront's `Tags.Items[].Key`.
  if (entries.some((entry) => entry.path.startsWith(`${path}.`))) {
    return undefined;
  }
  const index = new FieldIndex(source);
  for (const entry of entries) {
    if (entry.path !== path) continue;
    if ("field" in entry && typeof entry.field === "string") {
      const shape = index.has(entry.field)
        ? tagShape(index.get(entry.field))
        : undefined;
      if (shape) return { path: at, shape };
    }
    if (entry.type === "map<string, string>") return { path: at, shape: "map" };
  }
  const shapes = source.fields.flatMap((field) => tagShape(field) ?? []);
  return { path: at, shape: shapes.length === 1 ? shapes[0]! : fallback };
}

function keysAt(call: Call): { keys: string; member?: string } | undefined {
  const paths = call.sends.map((entry) => entry.path);
  const keys = paths
    .map((path) => path.replace(/\[\]$/, ""))
    .find((path) => KEYS.test(path));
  if (keys) return { keys };
  for (const path of paths) {
    const [, root, member] = /^(\w+)\[\]\.((?:Tag)?Key)$/i.exec(path) ?? [];
    if (root && TAGS.test(root)) return { keys: root, member };
  }
}

/**
 * Returns the one path besides the tags that the call takes, or undefined if
 * the call takes more, such as a resource type.
 */
function targetOf(
  source: Blueprint,
  call: Call,
  tags?: string,
): { target: string; arn?: string } | undefined {
  const index = new FieldIndex(source);
  const targets = new Set<string>();
  const options = new Set<string>();
  const needed = new Set<string>();
  for (const entry of call.sends) {
    const root = entry.path.split(/[.[]/)[0]!;
    if (root === tags || root === pageOf(call)?.sent) continue;
    const required = isMapped(entry)
      ? isRequiredBy(index.get(entry.field), call.name)
      : "required" in entry && entry.required;
    if (READ_OPTIONS.test(root) && !(required && entry.path === root)) continue;
    const path = entry.path.replace(/\[\]$/, "[0]");
    (isMapped(entry) || required ? targets : options).add(path);
    if (required) needed.add(path);
  }
  // A call can take a list of resources in place of the resource.
  if (!targets.size) for (const path of options) targets.add(path);
  // `Resources` and `Resources[0]` are the same list.
  for (const path of targets) {
    if (path.endsWith("[0]")) targets.delete(path.slice(0, -3));
  }
  // Lightsail takes the name, and optionally the ARN.
  const [name] = needed;
  const [arn, ...others] = [...targets].filter((path) => !needed.has(path));
  if (
    needed.size === 1 &&
    /^resourceName$/i.test(name!) &&
    arn &&
    /^resourceArn$/i.test(arn) &&
    !others.length
  ) {
    return { target: name!, arn };
  }
  const [target] = targets;
  return targets.size === 1 && /^\w+(\[0\])?$/.test(target!)
    ? { target: target! }
    : undefined;
}

/**
 * Returns the paths of the page token in a call's request and response,
 * undefined if the call returns its result at once, or null if the blueprint
 * doesn't say how to get the next page.
 */
export function pageOf(
  call: Call,
): { sent: string; returned: string } | undefined | null {
  const returns = call.returns.map((entry) => entry.path);
  // Some blueprints leave out `pageParameter`, though the call has a token.
  const sent =
    call.pageParameter ??
    call.sends.find(
      (entry) =>
        /^nextToken$/i.test(entry.path) && returns.includes(entry.path),
    )?.path;
  if (sent === undefined) {
    return returns.some((path) => /^(next\w*|\w*marker|\w*token)$/i.test(path))
      ? null
      : undefined;
  }
  const names = [
    `next${sent}`,
    sent,
    `next${sent.replace(/^starting/i, "")}`,
  ].map((name) => name.toLowerCase());
  for (const name of names) {
    const returned = returns.find((path) => path.toLowerCase() === name);
    if (returned) return { sent, returned };
  }
  return null;
}

/** Returns the field that a call is sent at a path, if the blueprint maps one. */
function sentAt(call: Call, path: string): string | undefined {
  return call.sends
    .filter(isMapped)
    .find((entry) => entry.path.replace(/\[\]$/, "[0]") === path)?.field;
}

/** Returns the fields with the name and the ARN that the tag calls take. */
function linkedFields(
  blueprint: Blueprint,
  field: Field,
  tag: TagCall & { source: Blueprint },
): { target: string; arn: string } | undefined {
  if (field.subResource?.blueprintId !== tag.source.id) return undefined;
  const parentOf = (path: string) => {
    const child = sentAt(tag.call, path);
    const link = field.subResource!.mappings.find(
      (entry) => entry.child === child,
    );
    return link && "parent" in link ? link.parent : undefined;
  };
  const target = parentOf(tag.target);
  const arn = tag.arn && parentOf(tag.arn);
  return target && arn ? { target, arn } : undefined;
}

const isArn = (value: string) => value.startsWith("arn:");

/**
 * Returns the blueprint's ARN in the form of `tags.arn`. Blueprints write the
 * partition as `aws`, and can name a field that has the account.
 */
function asChoice(value: string): string {
  return value
    .replace(/^arn:[^:]+/, "arn:{partition}")
    .replace(/^((?:[^:]*:){4})\{\w+\}/, "$1{account}");
}

/** Returns the forms that the blueprints record for the target of a call. */
function formsOf({ call, target }: TagCall) {
  return call.sends.flatMap((entry) =>
    "template" in entry &&
    entry.template &&
    entry.path.replace(/\[\]$/, "[0]") === target
      ? entry.template
      : [],
  );
}

/** Returns the forms for a resource, such as `{Arn}` or an ARN. */
function ownForms(
  blueprint: Blueprint,
  tag: TagCall & { source: Blueprint },
): string[] {
  return formsOf(tag)
    .filter((form) => (form.blueprintId ?? tag.source.id) === blueprint.id)
    .map((form) => form.value);
}

function arnAdvice(
  blueprint: Blueprint,
  tag: TagCall & { source: Blueprint },
): string {
  const form = ownForms(blueprint, tag).find(isArn);
  return `If the call takes an ARN that the read doesn't return, set tags.arn to its form${form ? `, such as ${asChoice(form)}` : ""}, and tags.arnEvidence to where AWS documents it`;
}

/**
 * Checks the ARN that the decisions give for the tag calls. The partition, the
 * region and the account have to be those of the run, and the whole key has to
 * be in the ARN. Otherwise the calls could change the tags of something else.
 */
function builtArn(
  blueprint: Blueprint,
  keys: string[],
  choice: { arn?: string; arnEvidence?: string },
  calls: ((TagCall & { source: Blueprint }) | undefined)[],
  fail: (reason: string) => never,
): BuiltArn {
  const template = choice.arn!;
  if (!choice.arnEvidence) {
    fail(
      "needs tags.arnEvidence, which says where AWS documents the form of tags.arn",
    );
  }
  const resource =
    /^arn:\{partition\}:[a-z0-9-]+:(?:\{region\})?:\{account\}:(.+)$/.exec(
      template,
    )?.[1];
  // A whole placeholder between two separators can't run into the next part.
  const parts = resource?.split(/[:/]/) ?? [];
  if (
    !parts.length ||
    parts.some((part) => !/^([\w.-]+|\{\w+\})$/.test(part))
  ) {
    fail(
      "needs a tags.arn such as arn:{partition}:glue:{region}:{account}:job/{Name}, with these placeholders for the partition, the region and the account, and a whole part for each field. A service without regions has an empty part in place of {region}",
    );
  }
  const fields = parts.flatMap((part) => /^\{(\w+)\}$/.exec(part)?.[1] ?? []);
  const wrong =
    keys.find((key) => !fields.includes(key)) ??
    fields.find(
      (name, i) =>
        !keys.includes(name) ||
        fields.indexOf(name) !== i ||
        // Deploy fills in these from the run.
        /^(partition|region|account)$/.test(name),
    );
  if (wrong) {
    fail(
      `needs each field of the key once in tags.arn, and no other field. The key is ${keys.join(" and ")}, so check ${wrong}`,
    );
  }
  const other = keys.find(
    (key) =>
      !/^(string|enum)$/.test(
        blueprint.fields.find((entry) => entry.name === key)?.type ?? "",
      ),
  );
  if (other) fail(`can't use tags.arn, because ${other} isn't a string`);

  // Leaves out the partition and the account, which the blueprints name in
  // different ways.
  const shapeOf = (value: string) => {
    const [, , service, region, , ...rest] = value.split(":");
    return [service, region, ...rest].join(":");
  };
  const unnamed = (value: string) => shapeOf(value).replace(/\{\w+\}/g, "{}");
  for (const entry of calls) {
    if (!entry) continue;
    const own = ownForms(blueprint, entry).filter(isArn);
    const different = own.find((form) => shapeOf(form) !== shapeOf(template));
    if (different) {
      fail(
        `has another ARN for ${entry.call.name} in the blueprint, which is ${asChoice(different)}`,
      );
    }
    const taken =
      !own.length &&
      formsOf(entry).find(
        (form) =>
          isArn(form.value) && unnamed(form.value) === unnamed(template),
      );
    if (taken) {
      fail(
        `has the ARN of ${taken.blueprintId ?? entry.source.id} in tags.arn, as ${entry.call.name} takes it`,
      );
    }
  }
  return { template, fields };
}

/** Returns the field of the resource whose value the tag calls take. */
function targetField(
  blueprint: Blueprint,
  field: Field,
  tag: TagCall & { source: Blueprint },
  spec: Decisions,
): string | undefined {
  const exists = (name: string | undefined) =>
    blueprint.fields.some(
      (entry) => entry.name === name && entry.type === "string",
    )
      ? name
      : undefined;
  const chosen = (spec.tags || undefined)?.resource;
  if (chosen) return exists(chosen);

  const sent = sentAt(tag.call, tag.target);
  if (tag.source === blueprint && sent) return exists(sent);
  const linked =
    field.subResource?.blueprintId === tag.source.id
      ? field.subResource.mappings.find((entry) => entry.child === sent)
      : undefined;
  if (linked && "parent" in linked && linked.parent) {
    return exists(linked.parent);
  }
  // Without such a record, only the resource's own ARN is certain. Another ARN
  // could be that of a role or a key.
  if (!/arn(\[0\])?$/i.test(tag.target)) return undefined;
  const own = ["arn", `${blueprint.name}arn`.toLowerCase()];
  const arns = blueprint.fields.filter(
    (entry) =>
      entry.role === "output" && own.includes(entry.name.toLowerCase()),
  );
  return arns.length === 1 ? exists(arns[0]!.name) : undefined;
}
