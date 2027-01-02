import {
  declareDetached,
  type BaseResource,
  type ResourceClass,
} from "@notation/resource";
import { loadProviderRegistry } from "src/provisioner/resource-registry";

/** How the class of a resource differs from the class that Notation ships. */
export type CustomClass = {
  /** Empty if the code changed the resource and not a class. */
  name: string;
  /**
   * The members that the class changes. Empty if it doesn't extend the class
   * in the installed package.
   */
  changes: string[];
  declaredAt?: string;
};

const builtInPackages = new Set(
  ["aws", "build", "cloudflare", "std"].map(
    (name) => `@notation/${name}/resources`,
  ),
);

/**
 * Who uses each member of a resource. The Blood engine has its own version of
 * the built-in types and never calls an `engine` member of their classes. An
 * `app` member is evaluated here for both engines, or only describes the
 * resource.
 */
const members: Record<keyof BaseResource, "engine" | "app"> = {
  schema: "engine",
  key: "engine",
  keyOf: "engine",
  create: "engine",
  find: "engine",
  rotate: "engine",
  rotateManually: "engine",
  read: "engine",
  update: "engine",
  delete: "engine",
  deleteTakesDependents: "engine",
  replaceCreatesFirst: "engine",
  readLag: "engine",
  readLagsCreate: "engine",
  requireCreateResult: "engine",
  untested: "engine",
  rejectChange: "engine",
  toState: "engine",
  toResult: "engine",
  toComparable: "engine",
  setOutput: "engine",
  kind: "app",
  type: "app",
  provider: "app",
  config: "app",
  checks: "app",
  id: "app",
  declaredId: "app",
  qualifiedId: "app",
  useId: "app",
  protectSensitiveRefs: "app",
  declaredAt: "app",
  group: "app",
  output: "app",
  publicUrls: "app",
  dependencies: "app",
  getParams: "app",
  planParams: "app",
  deriveParams: "app",
  contribute: "app",
  dependOn: "app",
  getDependencies: "app",
  getFixedDependencies: "app",
  getContributedParams: "app",
  outputRef: "app",
  credentials: "app",
  getOutputRefs: "app",
  "~state": "app",
  isStateRefTarget: "app",
};
const engineMembers = Object.entries(members)
  .filter(([, user]) => user === "engine")
  .map(([name]) => name);
const engineStatics = ["blocksDeleteOf", "deletes", "rejectChange"];

/**
 * Finds the resources of a built-in type whose class isn't the one in the
 * installed package, or changes what an engine takes from it.
 */
export async function customClasses(
  resources: BaseResource[],
): Promise<Map<BaseResource, CustomClass>> {
  const builtIn = resources.filter(({ type }) =>
    builtInPackages.has(packageOf(type)),
  );
  const { registry } = await loadProviderRegistry([
    ...new Set(builtIn.map(installedPackage)),
  ]);
  const custom = new Map<BaseResource, CustomClass>();
  for (const resource of builtIn) {
    const Original = registry.get(resource.type);
    const extended = Original && resource instanceof Original;
    const changes = extended ? changedMembers(resource, Original) : [];
    if (extended && changes.length === 0) continue;
    custom.set(resource, {
      name: className(resource),
      changes,
      ...(resource.declaredAt && { declaredAt: resource.declaredAt }),
    });
  }
  return custom;
}

const packageOf = (type: string) =>
  `@notation/${type.split("/", 1)[0]}/resources`;

// An optional service has its own subpath, such as `@notation/aws/resources/ecr`.
function installedPackage({ type, provider }: BaseResource): string {
  const name = packageOf(type);
  return provider.startsWith(`${name}/`) ? provider : name;
}

function changedMembers(
  resource: BaseResource,
  Original: ResourceClass<any, any, any>,
): string[] {
  const { id, config } = resource;
  const original = declareDetached(() => new Original(id, { config }));
  const differ = (a: object, b: object) => (name: string) =>
    definition(a, name) !== definition(b, name);
  return [
    ...new Set([
      ...engineMembers.filter(differ(resource, original)),
      ...engineStatics.filter(differ(resource.constructor, Original)),
    ]),
  ];
}

/** The value of a property, or its getter, whose results can differ. */
function definition(target: object, name: string): unknown {
  for (
    let owner: object | null = target;
    owner;
    owner = Object.getPrototypeOf(owner)
  ) {
    const property = Object.getOwnPropertyDescriptor(owner, name);
    if (property) return property.get ?? property.value;
  }
}

/** Empty for the classes that `defineResource` makes. */
function className({ constructor }: BaseResource): string {
  return /^(SimpleResource|DependencyAwareResource)\b/.test(constructor.name)
    ? ""
    : constructor.name;
}
