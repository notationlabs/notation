import { getDeclaredIn } from "./declared-in";
import { productName, resourceIdFor } from "./resource-id";
import type {
  Schema,
  SchemaItem,
  SchemaFromApi,
  ResolvedSchema,
  ResolveSchema,
  DefineResourceApiSchema,
  Params,
  Result,
  Output,
  State,
  ComputedPrimaryKey,
  CompoundKey,
  Contributions,
  PhysicalNames,
  Credentials,
  CreateResult,
} from "./resource.schema";
import type {
  OptionalIfAllPropertiesOptional,
  Fallback,
  NoInfer,
} from "./types";
import type {
  ResourceDeletion,
  ResourceOperationContext,
} from "./resource-operation";
import {
  finishCreate,
  tooLateToAsk,
  type AnswerRequest,
  type CreateConversation,
} from "./create-request";
import type { DurableObject } from "./durable-value";
import { UNKNOWN_AFTER_APPLY, toComparableParams } from "./diff-params";
import {
  captureCallSiteLazily,
  sortContributions,
  type CollectContext,
  type ContributedValues,
  type Contribution,
  type ContributionFunction,
} from "./contributions";
import {
  OutputRef,
  createPlanViews,
  deployLookup,
  deployViews,
  deriveParamsConfigView,
  forEachOutputRef,
  isDependencyRef,
  isDerived,
  isOutputRef,
  isOwnNameRef,
  isStateRef,
  markUnknownOutputRefs,
  planLookup,
  resolveOutputRefs,
  recordedLookup,
  stateOutputRef,
  type AnyOutputRef,
  type Derived,
  type IsUnknownOutput,
  type OutputReadListener,
  type CredentialRef,
  type DeepInputWith,
  type OutputLookup,
  type PlanViews,
  type RecordedOutputs,
  type StateRef,
} from "./output-ref";
import { ownPhysicalName } from "./physical-name";
import { getActiveResourceCollection } from "./resource-collection";
import type { StandardSchemaV1 } from "./standard-schema";
import {
  assertParamFields,
  validateValues,
  type ParamChecks,
} from "./value-validation";

export type { Schema, SchemaItem, DefineResourceApiSchema };

export type ResourceType = `${string}/${string}/${string}`;

/**
 * The config a resource takes for params `C`: each param takes its value, or
 * a ref or a derived value at any level. A param also takes a credential of
 * its type at any level. The top level is a mapped type, so that config
 * itself is not a ref, and a resource whose params are all optional takes no
 * options.
 */
export type ConfigInput<C> = {
  [K in keyof C]: DeepInputWith<C[K], "credential">;
};

/**
 * The values `contribute` takes for collected params `V`: as config takes,
 * and a `~state` ref at any level.
 */
export type ContributionInput<V> = {
  [K in keyof V]: DeepInputWith<V[K], "credential" | "state">;
};

/**
 * The dependencies as `deriveParams` receives them: each with its config
 * filled in. An entry can be a view of the dependency, an object whose
 * prototype is the dependency. So it can differ from the dependency in an
 * identity check, a `WeakMap` keyed by the dependency doesn't find it, and
 * a method that reads a private field of the dependency throws on it.
 * `outputRef`, `credentials` and `~state` run on the dependency.
 */
export type ResolvedDependencies<D> = {
  [K in keyof D]: ResolvedDependency<D[K]>;
};

/**
 * One dependency as `deriveParams` receives it, with its config filled in. A
 * helper that takes `deps.x` types its argument as
 * `ResolvedDependency<WorkerScriptInstance>`, not `WorkerScriptInstance`,
 * because the type of `deps.x` leaves out the private members of the
 * instance. Distributes over a union, so that an optional dependency has its
 * config filled in too.
 */
export type ResolvedDependency<R> = R extends {
  deriveParams(opts: { config: infer C }): unknown;
}
  ? Omit<R, "config"> & { readonly config: C }
  : R;

/** The options a resource takes after its ID. */
export type ResourceOpts<C, D> = OptionalIfAllPropertiesOptional<
  "config",
  ConfigInput<C>
> &
  OptionalIfAllPropertiesOptional<"dependencies", D> & {
    /** See `ParamChecks`. */
    checks?: { [K in keyof C]?: StandardSchemaV1 };
  };

/**
 * The arguments a resource takes after its ID. The options can be left out
 * when neither config nor dependencies has a required property.
 */
export type ResourceArgs<C, D> =
  {} extends ResourceOpts<C, D>
    ? [opts?: ResourceOpts<C, D>]
    : [opts: ResourceOpts<C, D>];

/**
 * The object types a resource's schema gives rise to.
 *
 * These are derived from the schema exactly once, when `defineSchema` is
 * called (see {@link InferResourceTypes}). Everything downstream — operation
 * callbacks, instances, dependency inference — is generic over this small
 * bag of plain object types, so the schema literal never re-enters type
 * inference.
 */
export type ResourceTypes = {
  params: any;
  compoundKey: any;
  primaryKey: any;
  result: any;
  state: any;
  output: any;
  collected: any;
  named: any;
  credentials: any;
  created: any;
};

export type InferResourceTypes<S extends ResolvedSchema> = {
  params: Params<S>;
  compoundKey: CompoundKey<S>;
  primaryKey: ComputedPrimaryKey<S>;
  result: Result<S>;
  state: State<S>;
  output: Output<S>;
  collected: Contributions<S>;
  named: PhysicalNames<S>;
  credentials: Credentials<S>;
  created: CreateResult<S>;
};

/**
 * The config a resource takes: its params less `Omitted` and less the params
 * with `physicalName`, which deploy generates. Collected params are
 * optional, because contributions can supply them.
 */
export type ConfigParams<
  T extends ResourceTypes,
  Omitted extends PropertyKey = never,
> = Omit<T["params"], Omitted | keyof T["collected"] | T["named"]> &
  Partial<
    Pick<
      T["params"],
      Exclude<keyof T["collected"], Omitted | T["named"]> & keyof T["params"]
    >
  >;

/**
 * Identifies a group by its type and ID. A group's ID is unique among groups
 * of the same type.
 */
export type ResourceGroupId = { type: string; id: string };

/**
 * Identifies the group a resource belongs to, and the groups that contain
 * it. `parents` is ordered from the outermost group, and is empty for a
 * group at the top level.
 */
export type ResourceGroupRef = ResourceGroupId & {
  parents: ResourceGroupId[];
};

/**
 * `resource`: something that deploy creates at a provider. `credential-source`:
 * a value that exists outside notation, which `credentialSourceResource`
 * builds. The reconciler reads this field and not `instanceof`, which fails
 * when two copies of this package are loaded.
 */
export type ResourceKind = "resource" | "credential-source";

type PublicUrls<T extends ResourceTypes> = (input: {
  params: T["params"];
  output: T["output"];
}) => string[];

export interface BaseResource {
  readonly kind: ResourceKind;
  readonly type: ResourceType;
  readonly provider: string;
  readonly schema: Schema;
  readonly config: any;
  /** See `ParamChecks`. */
  readonly checks?: ParamChecks;
  id: string;
  /** The ID without its provider and product, as v0.40 recorded it. */
  readonly declaredId: string;
  /** `id`, also while `useId` has another ID in its place. */
  readonly qualifiedId: string;
  /** Puts `id` in place of the ID, until the function that it returns runs. */
  useId(id: string): () => void;
  /** `file:line` of the code that declared the resource, when known. */
  readonly declaredAt?: string;
  /** The group the resource was added to, or null if it is in none. */
  group: ResourceGroupRef | null;
  readonly output: {};
  readonly publicUrls?: (input: { params: any; output: any }) => string[];
  readonly dependencies: Record<string, BaseResource | void>;
  readonly key: {};
  keyOf(output: {}): {};
  /**
   * `answer` answers the requests of a `create` that is a generator. Without
   * it, they are declined.
   */
  create: (
    params: any,
    context?: ResourceOperationContext,
    answer?: AnswerRequest,
  ) => Promise<{} | void>;
  find?: (params: any) => Promise<{}>;
  /** See `ResourceOperationsOptions.rotate`. */
  rotate?: Record<
    string,
    ((key: any, state: any) => Promise<unknown>) | undefined
  >;
  /** See `ResourceOperationsOptions.rotateManually`. */
  rotateManually?: Record<string, string | undefined>;
  read?: (
    key: any,
    context?: ResourceOperationContext,
    params?: any,
  ) => Promise<{}>;
  update?: (
    key: any,
    patch: any,
    params: any,
    state: any,
    context?: ResourceOperationContext,
    recorded?: any,
  ) => Promise<void>;
  delete: (
    key: any,
    state: any,
    context?: ResourceOperationContext,
    deletion?: ResourceDeletion,
  ) => Promise<void>;
  /** See `DefineResourceMeta.deleteTakesDependents`. */
  readonly deleteTakesDependents?: boolean;
  /** See `DefineResourceMeta.replaceCreatesFirst`. */
  readonly replaceCreatesFirst?: boolean;
  /** See `DefineResourceMeta.readLag`. */
  readonly readLag?: DefineResourceMeta["readLag"];
  /** See `DefineResourceMeta.requireCreateResult`. */
  readonly requireCreateResult?: boolean;
  /** See `DefineResourceMeta.untested`. */
  readonly untested?: boolean;
  /** See `DefineResourceMeta.readLagsCreate`. */
  readonly readLagsCreate?: boolean;
  /** See `ResourceOperationsOptions.rejectChange`. */
  readonly rejectChange?: RejectChange<any>;
  /**
   * The params the resource deploys with. Deploy creates the placeholder of
   * a dependency cycle before the other members exist, so it leaves out the
   * contributions that depend on them.
   */
  getParams(options?: {
    /** Leaves out each contribution that depends on one of these. */
    excludeContributionsFrom?: ReadonlySet<BaseResource>;
    /** The outputs that `~state` refs resolve to. */
    recordedOutputs?: RecordedOutputs;
    /** See `OutputReadListener`. */
    onOutputRead?: OutputReadListener;
  }): Promise<DurableObject>;
  toState(output: {}): {};
  toResult(result: {}): DurableObject;
  toComparable(output: {}): {};
  setOutput(result: {}): void;
  deriveParams?: (opts: {
    id: string;
    config: any;
    deps: any;
  }) => DurableObject | Promise<DurableObject>;
  /**
   * Adds values to the resource's collected params, or a function that
   * returns them from the outputs of `options.deps`. Throws once evaluation
   * has ended, or once the resource's params have been read.
   */
  contribute(values: {}): void;
  /**
   * @deprecated Contribute values instead. Place an output whole, join it
   * with `text`, or compute with it in `map` or `all`.
   */
  contribute<Deps extends Record<string, BaseResource>>(
    compute: ContributionFunction<Deps, {}>,
    options: { deps: Deps },
  ): void;
  /**
   * Makes the resource depend on another after it was constructed. Throws in
   * the same cases as `contribute`.
   */
  dependOn(resource: BaseResource): void;
  /**
   * Every resource this one depends on: its declared dependencies, those
   * added with `dependOn`, the deps of its function contributions, and the
   * resources whose output refs its config and contributions hold. A
   * `~state` ref, and a ref to the resource's own `physicalName` param, add
   * no dependency.
   */
  getDependencies(): BaseResource[];
  /**
   * The dependencies that do not come from contributions: the declared
   * dependencies, those added with `dependOn`, and the resources whose
   * output refs the config holds.
   */
  getFixedDependencies(): BaseResource[];
  /**
   * The collected params that contributions set, sorted. A function
   * contribution can set any collected param, so it counts as setting all
   * of them.
   */
  getContributedParams(options?: {
    /** Counts only the contributions that depend on one of these. */
    from?: ReadonlySet<BaseResource>;
  }): string[];
  /**
   * The params as a plan shows them. A value that holds an output not yet
   * deployed is `UNKNOWN_AFTER_APPLY` at its own path.
   */
  planParams(options?: {
    /** The outputs that `~state` refs resolve to. */
    recordedOutputs?: RecordedOutputs;
    /** See `OutputReadListener`. */
    onOutputRead?: OutputReadListener;
    /** See `IsUnknownOutput`. */
    isUnknownOutput?: IsUnknownOutput;
  }): Promise<Record<string, unknown>>;
  /** See `Resource.outputRef`. */
  outputRef(key: string): unknown;
  /** See `Resource.credentials`. */
  readonly credentials: {};
  /**
   * The output refs in the resource's config and in its contributions of
   * values. With `param`, only the refs in that param.
   */
  getOutputRefs(options?: { param?: string }): AnyOutputRef[];
  /**
   * Marks each param that takes a sensitive output as sensitive in `schema`.
   * Call it before the first use of `schema` to hide values.
   */
  protectSensitiveRefs(seen?: Set<BaseResource>): void;
  /** See `Resource["~state"]`. */
  readonly "~state": { outputRef(key: string): unknown };
  /**
   * Whether a `~state` ref names the resource. Deploy reads the outputs of
   * these resources from state once, at the start, before any params exist.
   */
  isStateRefTarget(): boolean;
}

export abstract class Resource<
  T extends ResourceTypes = ResourceTypes,
  D extends Record<string, BaseResource | void> = {},
  C extends Record<string, any> = T["params"],
> implements BaseResource {
  readonly kind: ResourceKind = "resource";
  config: ConfigInput<C>;
  readonly checks: ParamChecks;
  id: string;
  declaredId: string;
  #qualifiedId: string | undefined;
  declare readonly declaredAt?: string;
  group: ResourceGroupRef | null = null;
  output = null as any as T["output"];
  publicUrls?: PublicUrls<T>;
  dependencies = {} as NoInfer<D>;
  #collection = getActiveResourceCollection();
  #contributions: Contribution[] = [];
  #addedDependencies: BaseResource[] = [];
  // Set once code reads the params or dependencies. A later contribution
  // would be missing from what was read, so `contribute` throws.
  #sealed = false;
  #stateRefTarget = false;
  abstract type: ResourceType;
  abstract provider: string;
  declare readonly deleteTakesDependents?: boolean;
  declare readonly replaceCreatesFirst?: boolean;
  declare readonly readLag?: DefineResourceMeta["readLag"];
  declare readonly requireCreateResult?: boolean;
  declare readonly untested?: boolean;
  declare readonly readLagsCreate?: boolean;
  abstract schema: Schema;
  abstract create: (
    params: T["params"],
    context?: ResourceOperationContext,
    answer?: AnswerRequest,
  ) => Promise<T["created"]>;
  find?: (params: T["params"]) => Promise<T["primaryKey"] & {}>;
  rotate?: RotateOperations<T>;
  rotateManually?: { [K in keyof T["credentials"]]?: string };
  abstract read?: (
    key: T["compoundKey"],
    context?: ResourceOperationContext,
    params?: T["params"],
  ) => Promise<T["result"]>;
  abstract update?: (
    key: T["compoundKey"],
    patch: T["params"],
    params: T["params"],
    state: T["state"],
    context?: ResourceOperationContext,
    recorded?: Partial<T["params"]>,
  ) => Promise<void>;
  abstract delete: (
    key: T["compoundKey"],
    state: T["state"],
    context?: ResourceOperationContext,
    deletion?: ResourceDeletion,
  ) => Promise<void>;
  /**
   * Receives config with its refs and derived values filled in, and its
   * dependencies, each with its config filled in. At plan it receives views
   * of them; see `planParams`.
   */
  abstract deriveParams(opts: {
    id: string;
    config: C;
    deps: ResolvedDependencies<D>;
  }): Record<string, any> | Promise<Record<string, any>>;

  constructor(
    id: string,
    {
      config,
      dependencies,
      checks,
    }: {
      config?: ConfigInput<C>;
      dependencies?: D;
      checks?: { [K in keyof C]?: StandardSchemaV1 };
    } = {},
  ) {
    this.id = id;
    this.declaredId = id;
    this.config = config || ({} as ConfigInput<C>);
    this.checks = (checks ?? {}) as ParamChecks;
    this.dependencies = dependencies || ({} as D);
    // ResourceGroup.add() sets the group later, and does not push it again.
    this.#collection?.graph.resources.push(this);
    const declaredAt =
      declarationSite ??
      captureCallSiteLazily(new.target, {
        skipLibraryFrames: true,
      });
    // An own enumerable getter, so that a copy made with spread syntax keeps
    // the call site, as it would with a plain field.
    Object.defineProperty(this, "declaredAt", {
      get: declaredAt,
      enumerable: true,
    });
    return this;
  }

  get qualifiedId() {
    return this.#qualifiedId ?? this.id;
  }

  useId(id: string) {
    const previous = [this.id, this.#qualifiedId] as const;
    this.#qualifiedId = this.qualifiedId;
    this.id = id;
    return () => {
      [this.id, this.#qualifiedId] = previous;
    };
  }

  /**
   * Checks config when the resource is declared: every field and every check
   * names a param, and every value passes its validator and its check. A
   * check of a collected param waits for plan, as config holds only the
   * first of its items. The outputs that output refs point at are not known yet, so
   * issues that they could cause are left to plan and deploy; see
   * `validateValues`. A subclass calls this at the end of its constructor,
   * when the schema has been set.
   *
   * An async validator cannot throw from the constructor. Its result is
   * awaited when the resource graph has been collected, and is otherwise
   * left to plan and deploy.
   */
  protected checkDeclaration(): void {
    if (this.#collection?.declarationChecks === false) return;
    // A derived value that reads no ref is computed, and the result is
    // checked.
    const config = resolveOutputRefs(this.config, () => ({
      known: false,
    })) as Record<string, unknown>;
    assertParamFields(this, config);
    const pending = validateValues(
      this,
      config,
      "declaration",
      (value) => isOutputRef(value) || isDerived(value),
    );
    if (!pending) return;
    // Handled now, so that a rejection before collection awaits it is not
    // reported as unhandled. Collection still fails with it.
    pending.catch(() => {});
    if (this.#collection && !this.#collection.closed) {
      this.#collection.pendingValidations.push(pending);
    }
  }

  get key(): T["compoundKey"] {
    return this.keyOf(this.output);
  }

  keyOf(output: Partial<T["output"]>): T["compoundKey"] {
    const key = {} as Record<string, any>;
    for (const [k, v] of Object.entries<
      SchemaItem<any> & { primaryKey?: true; secondaryKey?: true }
    >(this.schema)) {
      if (v.primaryKey || v.secondaryKey) {
        key[k] = (output as any)[k];
      }
    }
    return key;
  }

  setOutput(output: T["output"]) {
    this.output = output;
  }

  toComparable(output: T["output"]): T["output"] {
    return toComparableParams(this.schema, output as Record<string, unknown>);
  }

  toState(output: T["output"]): T["state"] {
    const parsed = {} as Record<string, any>;
    for (const [k, v] of Object.entries(this.schema)) {
      if (v.hidden) continue;
      if (k in (output as any)) {
        parsed[k] = (output as any)[k];
      }
    }
    return parsed;
  }

  /**
   * Copies the properties of a provider result that the schema declares.
   */
  toResult(result: {}): DurableObject {
    const declared = {} as DurableObject;
    for (const key of Object.keys(this.schema)) {
      if (key in result) declared[key] = (result as any)[key];
    }
    return declared;
  }

  /**
   * Returns a ref to one of the resource's outputs. Place it whole in config
   * or in a contribution, join it with `text`, or compute with it in `map`.
   * The resource holding it depends on this one, and the real value is
   * filled in at deploy. An output that the schema makes optional gives a
   * ref to a value that can be undefined.
   */
  outputRef<K extends keyof T["output"] & string>(
    key: K,
  ): OutputRef<T["output"][K]> {
    if (this.schema[key]?.propertyType === "credential") {
      throw new Error(
        `${key} of ${this.id} is a credential. Use ${this.id}.credentials.${key} for a ref to it.`,
      );
    }
    return new OutputRef(this, [key]);
  }

  /**
   * A ref to each of the resource's credentials. Place it whole in the
   * config of the resource that takes the credential. That resource depends
   * on this one, and its operations receive the value in their params. State
   * holds a marker in place of the value.
   */
  get credentials(): {
    [K in keyof T["credentials"]]: CredentialRef<T["credentials"][K]>;
  } {
    const refs: Record<string, CredentialRef> = {};
    for (const [key, item] of Object.entries(this.schema)) {
      if (item.propertyType === "credential") {
        refs[key] = new OutputRef(this, [key], "credential");
      }
    }
    return refs as any;
  }

  getOutputRefs({ param }: { param?: string } = {}): AnyOutputRef[] {
    this.#sealed = true;
    const found: AnyOutputRef[] = [];
    const push = (token: AnyOutputRef) => found.push(token);
    const config = this.config as Record<string, unknown> | undefined;
    forEachOutputRef(param === undefined ? config : config?.[param], push);
    for (const contribution of this.#contributions) {
      if ("compute" in contribution) continue;
      const { values } = contribution;
      forEachOutputRef(param === undefined ? values : values[param], push);
    }
    return found;
  }

  /**
   * Reads outputs from the resource's state record, for the code of a
   * resource package. `outputRef(key)` returns a token that resolves to the
   * output in the record at the start of the deploy or plan, or to
   * undefined when there is no full record. When the deploy replaces this
   * resource, the token resolves to the output from before the replace. The
   * resource holding the token does not depend on this one. A redelivery of
   * the deploy uses the params that it recorded. The token can only be placed
   * in a contribution: `getDependencies` throws when config holds one.
   *
   * `outputRef` can read only a param that is `immutable`, `primaryKey` or
   * `secondaryKey`, or that has `physicalName`, or a computed output that is
   * `immutable` or `primaryKey`, and that is not `hidden`. It throws for any
   * other key, though the type accepts every output.
   */
  get "~state"(): {
    outputRef<K extends keyof T["output"] & string>(
      key: K,
    ): StateRef<T["output"][K]>;
  } {
    return {
      outputRef: (key) => {
        const token = stateOutputRef(this, key);
        this.#stateRefTarget = true;
        return token;
      },
    };
  }

  isStateRefTarget(): boolean {
    return this.#stateRefTarget;
  }

  contribute(values: ContributionInput<T["collected"]>): void;
  /**
   * @deprecated Contribute values instead. Place an output whole, join it
   * with `text`, or compute with it in `map` or `all`.
   */
  contribute<Deps extends Record<string, BaseResource>>(
    compute: ContributionFunction<Deps, T["collected"]>,
    options: { deps: Deps },
  ): void;
  contribute(
    input: unknown,
    options: { deps?: Record<string, BaseResource> } = {},
  ): void {
    // A library that contributes for the user, such as a group's
    // `contribute`, is skipped, so the error names the user's code.
    const callSite = captureCallSiteLazily(Resource.prototype.contribute, {
      skipLibraryFrames: true,
    });
    const contributor = () => callSite() ?? "an unknown call site";
    this.#assertOpen("contribute to");

    if (typeof input === "function") {
      this.#contributions.push({
        compute: input as ContributionFunction<any, Record<string, unknown>>,
        deps: options.deps ?? {},
        contributor,
      });
      return;
    }
    this.#contributions.push({
      values: this.#checkContribution(input as Record<string, unknown>),
      contributor,
    });
  }

  dependOn(resource: BaseResource): void {
    this.#assertOpen("add a dependency to");
    this.#addedDependencies.push(resource);
  }

  getDependencies(): BaseResource[] {
    const found = new Set(this.getFixedDependencies());
    for (const contribution of this.#contributions) {
      for (const dependency of contributionDependencies(this, contribution)) {
        found.add(dependency);
      }
    }
    return [...found];
  }

  getFixedDependencies(): BaseResource[] {
    this.#sealed = true;
    const found = new Set<BaseResource>();
    for (const dependency of Object.values(this.dependencies)) {
      if (dependency) found.add(dependency as BaseResource);
    }
    for (const dependency of this.#addedDependencies) found.add(dependency);
    forEachOutputRef(this.config, (token) => {
      // Create and update resolve config with the live output of each ref,
      // which a `~state` ref's target may not have yet.
      if (isStateRef(token)) {
        throw new Error(
          `The config of ${this.id} holds a ~state ref to ${token.resourceId}. A ~state ref can only be placed in a contribution.`,
        );
      }
      if (isDependencyRef(this, token)) found.add(token.resource);
    });
    return [...found];
  }

  getContributedParams({
    from,
  }: { from?: ReadonlySet<BaseResource> } = {}): string[] {
    this.#sealed = true;
    const params = new Set<string>();
    for (const contribution of this.#contributions) {
      if (from && !dependsOnAny(this, contribution, from)) continue;
      const keys =
        "compute" in contribution
          ? Object.keys(this.schema).filter(
              (key) =>
                this.schema[key]?.propertyType === "param" &&
                Boolean(this.schema[key].collect),
            )
          : Object.keys(contribution.values);
      for (const key of keys) params.add(key);
    }
    return [...params].sort();
  }

  async getParams({
    excludeContributionsFrom,
    recordedOutputs,
    onOutputRead,
  }: {
    excludeContributionsFrom?: ReadonlySet<BaseResource>;
    recordedOutputs?: RecordedOutputs;
    onOutputRead?: OutputReadListener;
  } = {}): Promise<T["params"]> {
    this.#sealed = true;
    this.protectSensitiveRefs();
    const reads = { recordedOutputs, onOutputRead };
    const config = this.#resolveRefs(this.config, false, reads);
    const derivedParams = await this.deriveParams({
      id: this.qualifiedId,
      config: deriveParamsConfigView(this, config) as C,
      deps: deployViews(
        this.dependencies,
        onOutputRead,
      ) as ResolvedDependencies<D>,
    });
    return (await this.#combineParams(config, derivedParams, {
      plan: false,
      excludeContributionsFrom,
      ...reads,
    })) as T["params"];
  }

  /**
   * At plan, `deriveParams` receives a view of config, and views of its
   * dependencies. Reading a value in config that a ref or a derived value
   * gives, when plan does not know it, throws `PendingOutput`. So does
   * reading the output of a dependency that has none yet, a required output
   * that is missing from a dependency's output, or such a value in the
   * config of a dependency. When `deriveParams` reads such a value, the plan
   * cannot tell which params are known: every param not set in config is
   * unknown. When it reads none, the plan is exact.
   *
   * A ref to the resource's own `physicalName` param is an `OwnPhysicalName`
   * in the result, here and in `getParams`, for the reconciler to fill in.
   * A credential is a credential marker. Reading either of them in the
   * config that `deriveParams` receives throws.
   */
  async planParams({
    recordedOutputs,
    onOutputRead,
    isUnknownOutput,
  }: {
    recordedOutputs?: RecordedOutputs;
    onOutputRead?: OutputReadListener;
    isUnknownOutput?: IsUnknownOutput;
  } = {}): Promise<Record<string, unknown>> {
    this.#sealed = true;
    this.protectSensitiveRefs();
    const reads = { recordedOutputs, onOutputRead, isUnknownOutput };
    const config = this.#resolveRefs(this.config, true, reads);
    const views = createPlanViews(onOutputRead, isUnknownOutput);
    const derivedParams = await tryAtPlan(views, () =>
      this.deriveParams({
        id: this.qualifiedId,
        config: deriveParamsConfigView(this, config, views.pending) as C,
        deps: views.of(this.dependencies) as ResolvedDependencies<D>,
      }),
    );
    if (derivedParams === undefined) {
      return this.#cautiousPlanParams(reads);
    }
    const params = await this.#combineParams(config, derivedParams, {
      plan: true,
      ...reads,
    });
    return markUnknownOutputRefs(withoutUndefined(params)) as Record<
      string,
      unknown
    >;
  }

  // An output ref can copy a sensitive value into an otherwise public
  // param. A derived ref can embed it in a longer string. Mark only this
  // instance, since other instances of the class have different inputs.
  protectSensitiveRefs(seen: Set<BaseResource> = new Set()): void {
    if (seen.has(this)) return;
    seen.add(this);
    const refs = this.getOutputRefs();
    // The ref can name a param that is itself sensitive only in its resource.
    for (const ref of refs) ref.resource.protectSensitiveRefs(seen);
    const sensitive = (ref: AnyOutputRef) =>
      Boolean(ref.resource.schema[ref.path[0]!]?.sensitive);
    if (!refs.some(sensitive)) return;
    for (const [param, item] of Object.entries(this.schema)) {
      if (item.propertyType !== "param" || item.sensitive) continue;
      if (this.getOutputRefs({ param }).some(sensitive)) {
        this.schema = { ...this.schema, [param]: { ...item, sensitive: true } };
      }
    }
  }

  async #cautiousPlanParams(
    reads: OutputReads,
  ): Promise<Record<string, unknown>> {
    const params: Record<string, unknown> = {};
    const config = this.config as Record<string, unknown>;
    const contributions = await this.#evaluateContributions(
      true,
      undefined,
      reads,
    );
    for (const [key, item] of Object.entries(this.schema)) {
      if (item.propertyType !== "param") continue;
      const value = item.collect
        ? this.#collect(
            key,
            item.collect,
            config[key],
            contributions,
            true,
            reads,
          )
        : this.#resolveRefs(config[key], true, reads);
      params[key] =
        value === undefined
          ? UNKNOWN_AFTER_APPLY
          : markUnknownOutputRefs(value);
    }
    return params;
  }

  async #combineParams(
    config: unknown,
    derivedParams: Record<string, unknown>,
    options: OutputReads & {
      plan: boolean;
      excludeContributionsFrom?: ReadonlySet<BaseResource>;
    },
  ): Promise<Record<string, unknown>> {
    const { plan, excludeContributionsFrom, ...reads } = options;
    const params: Record<string, unknown> = {
      ...(config as Record<string, unknown>),
      ...derivedParams,
    };
    const contributions = await this.#evaluateContributions(
      plan,
      excludeContributionsFrom,
      reads,
    );
    for (const [key, item] of Object.entries(this.schema)) {
      if (item.propertyType !== "param" || !item.collect) continue;
      params[key] = this.#collect(
        key,
        item.collect,
        params[key],
        contributions,
        plan,
        reads,
      );
    }
    return this.#resolveRefs(params, plan, reads) as Record<string, unknown>;
  }

  /**
   * Fills in the refs in `value` that are known, and computes the derived
   * values whose refs are known. A `~state` ref takes its value from
   * `recordedOutputs`. A ref to the resource's own
   * `physicalName` param becomes an `OwnPhysicalName`, as the name is
   * decided after the params.
   */
  #resolveRefs(
    value: unknown,
    plan: boolean,
    { recordedOutputs, onOutputRead, isUnknownOutput }: OutputReads,
  ): unknown {
    const lookup: OutputLookup = plan
      ? (token) => planLookup(token, isUnknownOutput)
      : deployLookup;
    const lookupRecorded = recordedLookup(recordedOutputs, { plan });
    return resolveOutputRefs(value, (token) => {
      if (isStateRef(token)) return lookupRecorded(token);
      if (isOwnNameRef(this, token)) {
        return { known: true, value: ownPhysicalName(token.path[0]!) };
      }
      onOutputRead?.(token.resource, token.path[0]!);
      return lookup(token);
    });
  }

  /**
   * Runs function contributions. Each one receives views of its deps, as
   * `deriveParams` does. When one reads an output that does not exist yet,
   * plan cannot tell which params it would set, so `unknown` is set and
   * `#collect` marks every collected param unknown.
   */
  async #evaluateContributions(
    plan: boolean,
    exclude?: ReadonlySet<BaseResource>,
    { onOutputRead, isUnknownOutput }: OutputReads = {},
  ): Promise<EvaluatedContributions> {
    const evaluated: EvaluatedContributions = { items: [], unknown: false };
    for (const contribution of this.#contributions) {
      if (exclude && dependsOnAny(this, contribution, exclude)) continue;
      if (!("compute" in contribution)) {
        evaluated.items.push(contribution);
        continue;
      }
      if (!plan) {
        const values = contribution.compute({
          deps: deployViews(contribution.deps, onOutputRead),
        });
        evaluated.items.push({
          values: this.#checkContribution(values),
          contributor: contribution.contributor,
        });
        continue;
      }
      const views = createPlanViews(onOutputRead, isUnknownOutput);
      const values = await tryAtPlan(views, () =>
        contribution.compute({ deps: views.of(contribution.deps) }),
      );
      if (values === undefined) {
        evaluated.unknown = true;
        continue;
      }
      evaluated.items.push({
        values: this.#checkContribution(values),
        contributor: contribution.contributor,
      });
    }
    return evaluated;
  }

  /**
   * Combines a collected param's value from config with its contributions.
   * Output refs are filled in first, so that `collect` compares real
   * values wherever they are known.
   */
  #collect(
    key: string,
    collect: (items: any[], context: CollectContext) => unknown,
    configured: unknown,
    contributions: EvaluatedContributions,
    plan: boolean,
    reads: OutputReads,
  ): unknown {
    if (contributions.unknown) return UNKNOWN_AFTER_APPLY;
    const items = sortContributions(
      contributions.items
        .filter((contribution) => contribution.values[key] !== undefined)
        .map((contribution) => ({
          value: contribution.values[key],
          contributor: contribution.contributor,
        })),
      (item) => item.value,
    );
    if (configured !== undefined) {
      items.unshift({
        value: configured,
        contributor: () => `the config of ${this.id}`,
      });
    }
    if (items.length === 0) return undefined;
    return collect(
      items.map((item) => this.#resolveRefs(item.value, plan, reads)),
      {
        resourceId: this.id,
        param: key,
        sensitive: Boolean(this.schema[key]?.sensitive),
        contributors: items.map((item) => item.contributor),
      },
    );
  }

  #checkContribution(values: Record<string, unknown>): Record<string, unknown> {
    const recorded: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
      const item = this.schema[key];
      if (!item || item.propertyType !== "param" || !item.collect) {
        throw new Error(
          `Cannot contribute ${key} to ${this.id}: ${this.type} does not collect it`,
        );
      }
      if (value !== undefined) recorded[key] = value;
    }
    return recorded;
  }

  #assertOpen(action: string): void {
    const reason = this.#collection?.closed
      ? "evaluation has ended"
      : this.#sealed
        ? "its params have already been read"
        : undefined;
    if (!reason) return;
    throw new Error(
      `Cannot ${action} ${this.id}: ${reason}. Contributions are accepted only while infra is being evaluated.`,
    );
  }
}

/**
 * The deps of a function contribution, or the resources whose output refs
 * a contribution of values holds.
 */
function contributionDependencies(
  holder: BaseResource,
  contribution: Contribution,
): BaseResource[] {
  if ("compute" in contribution) return Object.values(contribution.deps);
  const found: BaseResource[] = [];
  forEachOutputRef(contribution.values, (token) => {
    if (isDependencyRef(holder, token)) found.push(token.resource);
  });
  return found;
}

function dependsOnAny(
  holder: BaseResource,
  contribution: Contribution,
  resources: ReadonlySet<BaseResource>,
): boolean {
  return contributionDependencies(holder, contribution).some((dependency) =>
    resources.has(dependency),
  );
}

type OutputReads = {
  recordedOutputs?: RecordedOutputs;
  onOutputRead?: OutputReadListener;
  isUnknownOutput?: IsUnknownOutput;
};

type EvaluatedContributions = {
  items: ContributedValues[];
  // Set when a function contribution read a pending output at plan.
  unknown: boolean;
};

// Runs code that reads dependency views. Returns undefined when the code read
// a pending output, whether it then returned or threw. Any other error is the
// code's own, and deploy would throw it too.
async function tryAtPlan<T>(
  views: PlanViews,
  run: () => T | Promise<T>,
): Promise<T | undefined> {
  try {
    const result = await run();
    return views.readPending ? undefined : result;
  } catch (error) {
    if (views.readPending) return undefined;
    throw error;
  }
}

function withoutUndefined(
  params: Record<string, unknown>,
): Record<string, unknown> {
  const defined: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) defined[key] = value;
  }
  return defined;
}

/** The data lost when deleting a copy, given that copy's saved params. */
export type Deletes<Params> =
  string | false | ((deleted: Params) => string | false);

export type DefineResourceMeta<Params = any> = {
  deletes: Deletes<Params>;
  /** Refuse replacement, even with a loss protection override, until the resource has passed a live test. */
  untested?: true;
  /** Prevents taking over or deleting a named resource after an inconclusive create. */
  requireCreateResult?: true;
  type: ResourceType;
  /**
   * The types of dependency that a resource of this type must be deleted
   * before, and created again after, when deploy replaces the dependency.
   * A type is listed in two cases:
   *
   * 1. The provider refuses to delete the dependency while the resource
   *    depends on it. For example, AWS does not delete an EventBridge bus
   *    that has rules, so the rule type lists `EventBus.type`.
   * 2. The provider removes the resource with the dependency, and creating
   *    the dependency again does not restore it. For example, a Lambda
   *    function's reserved concurrency is lost when the function is
   *    replaced under the same name, so `LambdaFunctionConcurrency` lists
   *    `LambdaFunction.type`.
   *
   * Deploy uses this list only when it replaces a resource of a listed type
   * delete-first. See the reconciler docs.
   */
  blocksDeleteOf?: ResourceType[];
  /**
   * Set when `delete` uses its `deletion` argument. Deploy then lists state
   * before each delete of a resource of this type, to find the resources
   * that depend on it. Without it, `deletion` is undefined.
   */
  deleteTakesDependents?: boolean;
  /**
   * Set when every param that forces a replace is part of the key, so the
   * replacement can exist beside the replaced resource. Deploy then replaces
   * a resource of this type create-first when such a param changes, as it
   * does a type with a `physicalName` param. A create that fails then leaves
   * the replaced resource as it was. A replace that the user asks for with
   * `--replace`, while no such param changes, keeps the key, so it deletes
   * first.
   */
  replaceCreatesFirst?: boolean;
  /**
   * Set when the provider can report a new resource as not found for a
   * while after `create` returns. Deploy then reads the resource again
   * after a create when the read throws `ResourceNotFoundError`, every 2
   * seconds, up to `maxOperationAttempts` reads. With the default of 30,
   * that is about a minute. Without the flag, that read fails the create.
   */
  readLagsCreate?: boolean;
  /** Seconds after an update that a read can still return a field's previous value. */
  readLag?: number | ((field: string) => number);
  /**
   * The package or package subpath that exports this class, such as
   * `@notation/aws/resources`. Stored in state, so the class can be loaded
   * after its type is removed from code.
   */
  provider: string;
};

/**
 * Returns a message to fail plan and deploy with, or `undefined` to allow
 * the change. `previous` holds the params in state, as they were recorded:
 * a record written before a param existed lacks that param, and state holds
 * no `hidden` param. `desired` holds the params in code, or is `undefined`
 * when deploy would delete the resource because it is no longer in code. At
 * plan, a value in `desired` that comes from an output that doesn't exist
 * yet is `UNKNOWN_AFTER_APPLY`. So is such a value in deploy's check before
 * the deployment hold, for a resource whose dependencies have no state.
 */
export type RejectChange<Params> = (
  previous: Partial<Params>,
  desired: Params | undefined,
  context: RejectChangeContext,
) => string | undefined;

export type RejectChangeContext = {
  /**
   * True when deploy deletes the resource and creates it again: a param
   * that forces replacement changed, a resource that it depends on is
   * replaced and its type blocks that resource's delete, or the user asked
   * for the replace.
   */
  replace: boolean;
  /** Set when the user asked for the replace with `--replace`. */
  requested?: true;
};

/**
 * One function for each credential that the provider can issue again. It
 * returns a new value, and the provider revokes the value before it.
 */
export type RotateOperations<T extends ResourceTypes> = {
  [K in keyof T["credentials"]]?: (
    key: T["compoundKey"],
    state: T["state"],
  ) => Promise<T["credentials"][K]>;
};

export type ResourceOperationsOptions<
  T extends ResourceTypes,
  IntrinsicParams extends Partial<T["params"]>,
> = {
  /**
   * The public addresses to save after a successful read.
   */
  publicUrls?: (input: {
    params: T["params"];
    output: T["output"];
    dependencies: BaseResource["dependencies"];
  }) => string[];
  /**
   * Creates the resource, and returns the part of its key that the provider
   * assigns, and its credentials. Throws `ResourceAlreadyExistsError` when
   * the provider refuses the create because a resource with the same key
   * exists.
   *
   * A `create` that needs a value from a person is an async generator. See
   * `ask`.
   */
  create: (
    params: T["params"],
    context?: ResourceOperationContext,
  ) => Promise<T["created"]> | CreateConversation<T["created"]>;
  /**
   * Deploy calls the function of a credential when a resource that takes
   * the credential needs its value and deploy holds none, for example when
   * the resource is added in a later deploy. Without a function, plan and
   * deploy fail in that case, unless `notation deploy --replace` or
   * `--credential` names the credential.
   */
  rotate?: RotateOperations<T>;
  /**
   * For a credential without `rotate`, one sentence that tells the user how
   * to issue a new value at the provider, such as "Generate a new private
   * key in the GitHub App's settings, under Private keys." The error that
   * plan and deploy print for the credential shows it above the
   * `--credential` command.
   */
  rotateManually?: { [K in keyof T["credentials"]]?: string };
  /**
   * Finds the resource that a create with `params` makes, and returns what
   * that create would have returned. A class defines it when the provider
   * assigns the key, or part of it.
   *
   * It must match on an attribute that is unique, such as a name. It throws
   * `ResourceNotFoundError` when no resource matches. When the provider does
   * not keep the attribute unique and several resources match, it throws an
   * error that names them, so that deploy never takes over one of several.
   *
   * Deploy calls it before every create, and takes over the resource that it
   * returns instead of calling `create`. A later destroy then deletes that
   * resource. Leave `find` out of a class that must not take over a resource
   * that deploy didn't create.
   *
   * Deploy also calls it to look up a create with an unknown outcome, and to
   * delete the resource of a "creating" record.
   */
  find?: (params: T["params"]) => Promise<T["primaryKey"] & {}>;
  read?: (
    key: T["compoundKey"],
    context?: ResourceOperationContext,
    /**
     * The desired params, or the state record's params in the drift read of
     * a cycle's placeholder. A value can be unknown at plan. The read uses
     * them to choose what to observe, such as parts that the key doesn't
     * name. It may return a value from `params` only for a part that it saw
     * exists, and only in two cases: the provider never returns the value,
     * such as a Worker secret's source, or it returned an equivalent one, such
     * as a list without an order.
     */
    params?: T["params"],
  ) => Promise<T["result"]>;
  /**
   * A credential of another resource is passed in `patch` and `params` only
   * when its version differs from the version in this resource's record.
   * Every other credential is `undefined` in its place, so an update that
   * sends every param to the provider has to leave it out of the request.
   *
   * `state` has what the last read returned, so it can have a setting that
   * someone else has made. `recorded` has only the params of the last create or
   * update of this resource that finished, so use it to tell if the code had a
   * setting. `patch` can't tell that after an update that failed, because it
   * then names each param that the failed update could have changed. If such a
   * name isn't in `recorded`, the live value can come from the failed update or
   * from someone else.
   *
   * In `recorded`, a param is `undefined` if it takes a credential or has a
   * sensitive part, because the record doesn't have the value. Use `in` to see
   * if the code had it, and never compare it. A `hidden` param is never there.
   * `recorded` is absent if deploy doesn't know these params, such as after it
   * took over an existing resource, until an update has finished.
   */
  update?: (
    key: T["compoundKey"],
    patch: T["params"],
    params: T["params"],
    state: T["state"],
    context?: ResourceOperationContext,
    recorded?: Partial<T["params"]>,
  ) => Promise<void>;
  delete: (
    key: T["compoundKey"],
    state: T["state"],
    context?: ResourceOperationContext,
    deletion?: ResourceDeletion,
  ) => Promise<void>;
  deriveParams?: (opts: {
    config: Partial<T["params"]>;
  }) => IntrinsicParams | Promise<IntrinsicParams>;
  /**
   * Checks a change to a resource that has a state record, before deploy
   * changes anything. Plan and deploy call it for each such resource, and
   * for each resource of this type in state that is no longer in code.
   * `notation destroy` doesn't call it. Use it for a change that would lose
   * data, which a single param's `rejectReplace` can't see.
   */
  rejectChange?: RejectChange<T["params"]>;
};

// A dependency can have an output that is unknown at plan. Returning its
// ref lets the planner compute the other params independently.
type DerivedParams<P> = {
  [K in keyof P]?: P[K] | OutputRef<P[K]> | Derived<P[K]>;
};

export type ResourceDependenciesBuilder<
  T extends ResourceTypes,
  IntrinsicParams extends Partial<T["params"]>,
  Dependencies extends Record<string, BaseResource | void>,
  Operations = {},
> = {
  deriveParams: <DepAwareParams extends DerivedParams<T["params"]>>(
    deriveParams: (opts: {
      id: string;
      config: T["params"];
      deps: ResolvedDependencies<Dependencies>;
    }) => DepAwareParams | Promise<DepAwareParams>,
  ) => ResourceClass<
    T,
    Dependencies,
    ConfigParams<T, keyof IntrinsicParams | keyof DepAwareParams>,
    {},
    Operations
  >;
};

export type ResourceClass<
  T extends ResourceTypes,
  D extends Record<string, BaseResource | void> = {},
  C extends Record<string, any> = T["params"],
  IntrinsicParams extends Partial<T["params"]> = {},
  Operations = {},
> = {
  new (id: string, ...args: ResourceArgs<C, D>): Resource<T, D, C> & Operations;
  readonly deletes: Deletes<T["params"]>;
  readonly product: string;
  resourceId(id: string): string;
  readonly type: ResourceType;
  /** Lets plan hide sensitive fields of resources declared only in state. */
  readonly schema: Schema;
  /** See `DefineResourceMeta.blocksDeleteOf`. */
  readonly blocksDeleteOf: readonly ResourceType[];
  readonly provider: string;
  /** See `ResourceOperationsOptions.rejectChange`. */
  readonly rejectChange?: RejectChange<T["params"]>;
  requireDependencies: <
    Dependencies extends Record<string, BaseResource | void>,
  >() => ResourceDependenciesBuilder<
    T,
    IntrinsicParams,
    Dependencies,
    Operations
  >;
};

type OptionalOperation = "find" | "read" | "update";
type Implemented<Options> = {
  [K in OptionalOperation]: [Options] extends [Record<K, {}>] ? K : never;
}[OptionalOperation];

type CheckedOperations<Expected, Actual> = Expected &
  Actual &
  Record<Exclude<keyof Actual, keyof Expected>, never>;

export type ResourceSchemaBuilder<T extends ResourceTypes> = {
  defineOperations: <
    IntrinsicParams extends Partial<T["params"]> = {},
    Options = {},
  >(
    opts: CheckedOperations<
      ResourceOperationsOptions<T, IntrinsicParams>,
      Options
    >,
  ) => ResourceClass<
    T,
    {},
    ConfigParams<T, keyof IntrinsicParams>,
    IntrinsicParams,
    Record<Implemented<Options>, {}>
  >;
};

export type ResourceBuilder<ApiSchema extends DefineResourceApiSchema> = {
  defineSchema: <
    S extends Schema &
      SchemaFromApi<
        ApiSchema["Key"],
        ApiSchema["CreateParams"],
        Fallback<ApiSchema["UpdateParams"], ApiSchema["CreateParams"]>,
        Fallback<ApiSchema["ReadResult"], {}>
      >,
  >(
    schema: S,
  ) => ResourceSchemaBuilder<InferResourceTypes<ResolveSchema<S>>>;
};

export function defineResource<ApiSchema extends DefineResourceApiSchema>(
  meta: DefineResourceMeta<ApiSchema["CreateParams"]>,
): ResourceBuilder<ApiSchema> {
  return {
    defineSchema<
      S extends Schema &
        SchemaFromApi<
          ApiSchema["Key"],
          ApiSchema["CreateParams"],
          Fallback<ApiSchema["UpdateParams"], ApiSchema["CreateParams"]>,
          Fallback<ApiSchema["ReadResult"], {}>
        >,
    >(schema: S): ResourceSchemaBuilder<InferResourceTypes<ResolveSchema<S>>> {
      type T = InferResourceTypes<ResolveSchema<S>>;
      // The cast skips re-relating this literal to ResourceSchemaBuilder:
      // defineOperations restates the declared signature verbatim, and
      // structurally verifying the deferred conditionals inside it costs
      // ~350ms of check time in every program that includes this file.
      const builder = {
        defineOperations<
          IntrinsicParams extends Partial<T["params"]> = {},
          Options = {},
        >(
          opts: CheckedOperations<
            ResourceOperationsOptions<T, IntrinsicParams>,
            Options
          >,
        ): ResourceClass<
          T,
          {},
          ConfigParams<T, keyof IntrinsicParams>,
          IntrinsicParams,
          Record<Implemented<Options>, {}>
        > {
          if (meta.requireCreateResult && opts.find) {
            throw new Error(
              "A resource that requires a create result cannot use find.",
            );
          }
          // All instances share this function, because the Blood engine compares
          // it to find out whether an app has changed a class.
          async function create(
            this: unknown,
            params: T["params"],
            context?: ResourceOperationContext,
            answer?: AnswerRequest,
          ): Promise<T["created"]> {
            return finishCreate<T["created"]>(
              opts.create.call(this, params, context),
              context ? tooLateToAsk : answer,
            );
          }
          class SimpleResource<
            D extends Record<string, BaseResource | void> = {},
            C extends Record<string, any> = ConfigParams<
              T,
              keyof IntrinsicParams
            >,
          > extends Resource<T, NoInfer<D>, NoInfer<C>> {
            static type = meta.type;
            static deletes = meta.deletes;
            static product = productName(meta);
            static resourceId(id: string) {
              return resourceIdFor(meta, id);
            }
            static schema = schema;
            static provider = meta.provider;
            type = meta.type;
            static blocksDeleteOf = meta.blocksDeleteOf ?? [];
            deleteTakesDependents = meta.deleteTakesDependents ?? false;
            replaceCreatesFirst = meta.replaceCreatesFirst ?? false;
            readLag = meta.readLag;
            readLagsCreate = meta.readLagsCreate ?? false;
            requireCreateResult = meta.requireCreateResult;
            untested = meta.untested;
            // A dependent can also be replaced when its parent is deleted.
            // Both engines check that cascade through rejectChange.
            static rejectChange: RejectChange<T["params"]> | undefined =
              meta.untested
                ? (previous, desired, context) =>
                    context.replace
                      ? "Cannot replace an untested resource."
                      : opts.rejectChange?.(previous, desired, context)
                : opts.rejectChange;
            get rejectChange() {
              return SimpleResource.rejectChange;
            }
            provider = meta.provider;
            schema = schema;
            create = create;
            publicUrls: PublicUrls<T> | undefined =
              opts.publicUrls &&
              ((input) =>
                opts.publicUrls!({
                  ...input,
                  dependencies: this.dependencies,
                }));
            find = opts.find;
            rotate = opts.rotate;
            rotateManually = opts.rotateManually;
            read = opts.read ? opts.read : undefined;
            update = opts.update ? opts.update : undefined;
            delete = opts.delete;

            constructor(
              id: string,
              args?: {
                config?: NoInfer<ConfigInput<C>>;
                dependencies?: NoInfer<D>;
                checks?: { [K in keyof C]?: StandardSchemaV1 };
              },
            ) {
              super(new.target.resourceId(id), args);
              this.declaredId = id;
              this.checkDeclaration();
            }

            async deriveParams(input: {
              id: string;
              config: C;
              deps: ResolvedDependencies<D>;
            }) {
              if (!opts.deriveParams) return {};
              return await opts.deriveParams({
                config: input.config as Partial<T["params"]>,
              });
            }

            static requireDependencies<
              Dependencies extends Record<string, BaseResource | void>,
            >() {
              return {
                deriveParams<DepAwareParams extends DerivedParams<T["params"]>>(
                  deriveParams: (opts: {
                    id: string;
                    config: T["params"];
                    deps: ResolvedDependencies<Dependencies>;
                  }) => DepAwareParams | Promise<DepAwareParams>,
                ) {
                  return class DependencyAwareResource extends SimpleResource<
                    Dependencies,
                    ConfigParams<
                      T,
                      keyof DepAwareParams | keyof IntrinsicParams
                    >
                  > {
                    async deriveParams(input: {
                      id: string;
                      config: ConfigParams<
                        T,
                        keyof DepAwareParams | keyof IntrinsicParams
                      >;
                      deps: ResolvedDependencies<Dependencies>;
                    }) {
                      const superParams = await super.deriveParams(input);
                      return {
                        ...superParams,
                        ...(await deriveParams({
                          id: input.id,
                          config: input.config as T["params"],
                          deps: input.deps,
                        })),
                      };
                    }
                  };
                },
              };
            }
          }

          return SimpleResource as any;
        },
      };
      return builder as ResourceSchemaBuilder<
        InferResourceTypes<ResolveSchema<S>>
      >;
    },
  };
}

// Backwards-compatible alias (existing code uses `resource()`)
export const resource = defineResource;

export function isResourceClass(
  value: unknown,
): value is ResourceClass<any, any, any> {
  return (
    typeof value === "function" &&
    typeof (value as { type?: unknown }).type === "string" &&
    typeof (value as { provider?: unknown }).provider === "string"
  );
}

let declarationSite: (() => string | undefined) | undefined;

/** Capture the caller now, before evaluation defers construction of the group. */
export function deferredDeclaration(below: Function, declaration: unknown) {
  const caller = captureCallSiteLazily(below, { skipLibraryFrames: true });
  return <T>(build: () => T) => {
    const previous = declarationSite;
    declarationSite = () => {
      const path = getDeclaredIn(declaration)?.path;
      const site = caller();
      if (!path || site?.includes(path + ":")) return site;
      return path;
    };
    try {
      return build();
    } finally {
      declarationSite = previous;
    }
  };
}
