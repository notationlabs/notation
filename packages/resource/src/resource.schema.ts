import type {
  DeepPartial,
  DeepPartialValue,
  OmitOptional,
  PickOptional,
  Simplify,
} from "./types";
import type { Durable } from "./durable-value";
import type { CollectContext } from "./contributions";
import type { StandardSchemaV1 } from "./standard-schema";
import type { PhysicalNameRule } from "./physical-name";

export type DefineResourceApiSchema = {
  Key: any;
  CreateParams: any;
  UpdateParams: any;
  ReadResult: any;
};

/**
 * The place of a sensitive value in a field. A `*` matches each map key or
 * list index. For example, `{ path: ["Variables", "*"] }` shows the names of
 * the variables. `except` lists the keys at the end of the path that can't
 * hold a secret, and stay visible.
 */
export type SensitivePath = {
  path: readonly string[];
  except?: readonly string[];
};

/**
 * A schema item describes one property of a resource: what it does in the
 * engine, and the validator for its value.
 */
export type SchemaItem<T = any> = {
  /**
   * Validates the property's value. Any Standard Schema can be used. Its
   * output type is the property's type, and must be assignable to the type
   * the resource's API schema gives the property.
   *
   * The engine checks values with the validator but keeps the values it was
   * given, not the validator's output. So the validator's input type must
   * also be assignable to the property's type, and a validator that
   * transforms its input does not compile. A default that a validator fills
   * in for an optional property is not applied either.
   */
  value: StandardSchemaV1<T, T>;
  /**
   * Keeps the value out of state, workflow logs, events, plans and errors,
   * which have a salted hash or `HIDDEN` in its place. To hide only part of
   * the field, give its path, or a list of paths.
   *
   * The value of a key stays in state, because deploy can't find or delete a
   * resource without it.
   */
  sensitive?: true | SensitivePath | readonly SensitivePath[];
  hidden?: true;
  volatile?: true;
} & (
  | {
      propertyType: "param";
      presence: "required" | "optional";
      immutable?: true;
      primaryKey?: true;
      secondaryKey?: true;
      /**
       * If set, plan and deploy fail when a change to the param would replace
       * the resource, also a change that someone made outside deploy. The
       * function returns the error message.
       */
      rejectReplace?: (previous: T, desired: T) => string;
      /**
       * The value that the remote has when the param is not set. Plan and
       * drift detection use it as the value of a param that config leaves
       * unset, or that state does not hold, so a remote that differs from it
       * is changed back to it. A read is never filled with it: a field that
       * a read leaves out was not read.
       *
       * `null` declares that an unset param leaves the field unset in the
       * remote, and a read then returns `null` for an unset field. The
       * default reaches `update` only in its `patch`: the params that the
       * operations receive leave the param unset.
       */
      default?: T;
      /**
       * Makes the param collected: any code can add to it with the
       * resource's `contribute`, and this rule combines what was added. The
       * items are the value set in config, if any, followed by every
       * contribution, sorted by content so that their order never depends
       * on the order code ran in. `collect` is not called when there are no
       * items.
       *
       * `contribute` takes the type of the items that the rule declares. A
       * rule that joins lists declares whole items, such as
       * `(items: Binding[][]) => items.flat()`, so that each contribution
       * gives every required field.
       */
      // A method, so that a rule can declare items narrower than
      // `CollectItem<T>`. A method's parameter is bivariant, so this also
      // lets through any item type that `CollectItem<T>` is assignable to,
      // such as a wider type or one with other optional fields, and
      // `contribute` then takes it.
      collect?(items: CollectItem<T>[], context: CollectContext): T;
      /**
       * Marks the param as the resource's physical name. Deploy fills it
       * with a name generated from the resource ID that fits the rule. The
       * name is kept in state, so later deploys use the same one. The
       * params that an operation receives always hold the field. The config
       * type leaves the param out, and neither config nor `deriveParams`
       * can supply it.
       */
      physicalName?: PhysicalNameRule;
    }
  | {
      propertyType: "computed";
      presence: "required" | "optional";
      primaryKey?: true;
      /**
       * Declares that only a replace changes the output: no update of the
       * resource changes it, and nothing outside the resource does either.
       * A computed `primaryKey` is treated as immutable without the flag.
       * `~state` can then read the output.
       *
       * Unlike a param's `immutable`, the flag never makes deploy replace
       * the resource. It is a claim about the provider, which the types
       * cannot check. Deploy checks it after each update: when the update
       * changed the output, deploy records the new value and fails with an
       * error that names the output.
       */
      immutable?: true;
    }
  | {
      /**
       * A secret that the provider returns from `create`, and from the
       * `rotate` operation of the same name when the resource has one. Read
       * never returns it.
       *
       * Deploy keeps the value in memory only. It is not written to state or
       * to a step result, and it is removed from error messages. Another
       * resource takes the value through `resource.credentials.<name>`, and
       * its operations receive the value in their params.
       *
       * Deploy gets a new value when a resource that takes the credential
       * needs one and deploy holds none: it calls `rotate`, and then updates
       * every resource that takes the credential. Without `rotate`, plan
       * fails, unless `notation deploy --credential` or `--replace` names
       * it, and the error prints the `rotateManually` sentence of the
       * resource's class. A source's credential is loaded with
       * `loadCredential` instead, and no other resource is updated.
       */
      propertyType: "credential";
    }
);

/** A schema as authored: metadata per property. */
export type Schema = Record<string, SchemaItem<any>>;

/**
 * A schema whose items all carry a resolved value type.
 *
 * Deliberately loose (the mappers read `resolvedType` and the metadata flags
 * conditionally): schema safety is enforced where schemas are authored, via
 * {@link SchemaFromApi}, not in the type plumbing downstream of it.
 */
export type ResolvedSchema = Record<string, any>;

/**
 * Pairs each schema item with its value type, the output type of its
 * validator. Computed once per resource, when the schema is defined.
 *
 * The reconciler records params, read results and state, so each value type
 * is made durable here. A `Buffer` or another class instance in a validator's
 * output type becomes `never`, and a provider that returns one does not compile.
 */
export type ResolveSchema<S extends Schema> = {
  [K in keyof S]: S[K] & {
    /** Type-level only: no schema item has this property at runtime. */
    resolvedType: Durable<StandardSchemaV1.InferOutput<S[K]["value"]>>;
  };
};

export type ComputedPrimaryKey<S extends ResolvedSchema> = FallbackToVoid<
  MapSchema<S, { propertyType: "param" }, "primaryKey">
>;

type FallbackToVoid<T> = {} extends T ? void : T;

export type CompoundKey<S extends ResolvedSchema> = MapSchema<
  S,
  never,
  "primaryKey" | "secondaryKey"
>;

export type Params<S extends ResolvedSchema> = MapSchema<
  S,
  { propertyType: "computed" } | CredentialItem
>;

export type Result<S extends ResolvedSchema> = DeepPartial<
  MapSchema<S, { propertyType: "param" } | CredentialItem>
>;

export type Output<S extends ResolvedSchema> = MapSchema<S, CredentialItem>;

type CredentialItem = { propertyType: "credential" };

/** The value type of each `credential` property. */
export type Credentials<S extends ResolvedSchema> = {
  [
    K in keyof S as S[K] extends CredentialItem ? K : never
  ]: S[K]["resolvedType"];
};

/**
 * What `create` returns: the part of the primary key that the provider
 * assigns, and every credential.
 */
export type CreateResult<S extends ResolvedSchema> =
  {} extends Credentials<S>
    ? ComputedPrimaryKey<S>
    : Simplify<
        ([ComputedPrimaryKey<S>] extends [void] ? {} : ComputedPrimaryKey<S>) &
          Credentials<S>
      >;

/**
 * An item that `collect` receives for a param of type `T`. The fields of an
 * object are optional, as each item supplies some of them. The items of an
 * array are required, as an `undefined` item stays in a merged list.
 */
// An object param gives `DeepPartial<T>`, a mapped type, from which a call
// of `mergeContributions` infers its `T`.
type CollectItem<T> =
  NonNullable<T> extends readonly unknown[]
    ? DeepPartialValue<T>
    : DeepPartial<T>;

/**
 * The values `contribute` accepts: one per collected param, typed as the
 * items its `collect` rule takes.
 */
export type Contributions<S extends ResolvedSchema> = {
  [
    K in keyof S as S[K] extends { collect: Function } ? K : never
  ]?: S[K] extends {
    collect: (items: (infer Item)[], ...rest: any[]) => any;
  }
    ? Item
    : never;
};

/** The names of the params that have `physicalName`, which deploy generates. */
// `keyof` a remapped type, not an indexed access. For a schema with an index
// signature, the indexed access gives `string`, and `ConfigParams` then
// omits every param.
export type PhysicalNames<S extends ResolvedSchema> = keyof {
  [K in keyof S as S[K] extends { physicalName: object } ? K : never]: never;
};

export type State<S extends ResolvedSchema> = MapSchema<
  S,
  { hidden: true } | CredentialItem
>;

/**
 * What a schema must look like for a given API schema: propertyType,
 * presence and mutability are forced per key by where (and how) the key
 * appears in the API types. The output type of each item's validator must be
 * assignable to the API's type for that key.
 */
export type SchemaFromApi<
  ApiCompoundKey,
  ApiCreateParams,
  ApiUpdateParams,
  ApiReadResult,
> = {
  [K in keyof ApiCompoundKey]: SchemaItem<ApiCompoundKey[K]> &
    ({ primaryKey: true } | { secondaryKey: true });
} & {
  [
    K in keyof OmitOptional<Omit<ApiCreateParams, keyof ApiCompoundKey>>
  ]: SchemaItem<ApiCreateParams[K]> & {
    propertyType: "param";
    presence: "required";
  };
} & {
  [
    K in keyof PickOptional<Omit<ApiCreateParams, keyof ApiCompoundKey>>
  ]: SchemaItem<ApiCreateParams[K]> & {
    propertyType: "param";
    presence: "optional";
  };
} & {
  [K in keyof Omit<ApiCreateParams, keyof ApiUpdateParams>]: SchemaItem<
    ApiCreateParams[K]
  > & {
    propertyType: "param";
    immutable: true;
  };
} & {
  [
    K in keyof Omit<ApiReadResult, keyof ApiCreateParams | keyof ApiCompoundKey>
  ]: SchemaItem<ApiReadResult[K]> & {
    propertyType: "computed";
  };
};

/**
 * Maps each item to its resolved value type.
 * Makes optional fields optional.
 * Excludes properties matching the `ExcludeConditions` type.
 * When `IncludeKey` is given, keeps only items that have that property.
 */
export type MapSchema<
  S extends ResolvedSchema,
  ExcludeConditions = never,
  IncludeKey = any,
> = Simplify<
  {
    [
      K in keyof S as S[K] extends { presence: "optional" } | ExcludeConditions
        ? never
        : IncludeKey extends keyof S[K]
          ? K
          : never
    ]: S[K]["resolvedType"];
  } & {
    [
      K in keyof S as S[K] extends ExcludeConditions
        ? never
        : S[K] extends { presence: "optional" }
          ? IncludeKey extends keyof S[K]
            ? K
            : never
          : never
    ]?: S[K]["resolvedType"];
  }
>;
