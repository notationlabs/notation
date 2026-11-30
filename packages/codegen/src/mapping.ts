/** What the generated code does when an operation fails with an error. */
export type ErrorAction =
  /** The call throws Cloudflare's error. */
  | "fail"
  /** The call returns `undefined`. */
  | "notFound"
  /** The wrapper returns this value. */
  | { value: unknown }
  /** The operation fails with this message, which replaces Cloudflare's. */
  | { message: string };

/** A call of a blueprint, and the name of the operation that sends it. */
export type OperationCall = {
  /** The call's name in the blueprint, such as `GET /accounts/{account_id}`. */
  call: string;
  /** The operation's name in the generated code, such as `GetBucket`. */
  name: string;
};

/**
 * Maps a resource onto the fields of a blueprint. The generator reads the
 * facts about the provider from the blueprint: types, allowed values,
 * presence, which call creates, changes and reads each field, and errors.
 * The mapping holds notation's choices only.
 *
 * One blueprint can map to several resources. Each resource owns the fields
 * under its `root`, less the fields it excludes. Every field of the
 * blueprint must be owned by exactly one resource, or be excluded and owned
 * by none. An input field that a resource owns is a param, and an output
 * field is a computed value.
 */
export type ResourceMapping = {
  name: string;
  type: string;
  /**
   * The blueprint file, relative to the `blueprints` directory of the
   * blueprints repo, such as `cloudflare/r2/bucket.json`.
   */
  blueprint: string;
  /**
   * The path of the field whose fields the resource owns, or `""` for the
   * whole blueprint. A path that ends in `[]`, such as `lifecycle.rules[]`,
   * makes one resource per entry of the list, and the resource owns the
   * entry's fields.
   */
  root: string;
  /**
   * The key params, by the field path of each. A key field outside the root
   * must be in the blueprint's identity key. Every identity key field must
   * be a key, and a resource per entry needs a key field in the entry.
   */
  key: Record<string, { field: string; role: "primaryKey" | "secondaryKey" }>;
  /**
   * Fields that are not params, by field path, each with the reason. A
   * path excludes the field and every field inside it.
   */
  exclude?: Record<string, string>;
  /** Object fields whose fields are params, in place of the object. */
  expand?: string[];
  /**
   * Names a param or computed value that is not the PascalCase of its
   * field's name, or makes an optional param required.
   */
  params?: Record<string, { field?: string; presence?: "required" }>;
  /**
   * For a resource that exists while a field has a value, such as public
   * access while `enabled` is true. The field is not a param. Create sets
   * it to `value`, and delete sets it to the field's default.
   */
  exists?: { field: string; value: string };
  /**
   * Key params that the runtime derives, by the name of the runtime function
   * that returns each, such as `{ AccountId: "accountId" }`.
   */
  derive?: Record<string, string>;
  /** Params that the read returns but that are not read, with the reason. */
  unread?: Record<string, string>;
  /**
   * The calls that the resource's operations send. Without them, the
   * generator writes the schema module only.
   *
   * A resource per entry of a list sends the list's read call with `read`,
   * and its change call with `create`, `update` and `delete`. A resource
   * with `exists` sends the field's change call with `create` and
   * `delete`, and has no update. Each operation has a name of its own, so
   * that the mapping can decide its errors.
   */
  operations?: {
    create: OperationCall;
    update?: OperationCall;
    read: OperationCall;
    delete: OperationCall;
  };
  /**
   * Per operation name, the action for each error of the operation's call.
   * An error's id is its code and kind, such as `10006 not found`, or its
   * status and kind when it has no code, such as `status 400 invalid input`.
   * The generator fails if an error is missing. An action here for an error
   * of every call overrides the one in `everyCall`.
   */
  errors?: Record<string, Record<string, ErrorAction>>;
  /** The action for each error that every call can return, by id. */
  everyCall?: Record<string, ErrorAction>;
};

/** The provider package's choices, in its `codegen.config.ts`. */
export type CodegenConfig = {
  /**
   * The module that the generated code imports `send`, `sendCreate`,
   * `query`, `withoutNulls` and the `Operation` type from, such as `src/api/operation`.
   * `sendCreate` reports a failure that may have taken effect as a create
   * of unknown outcome.
   */
  runtime: string;
  /** The package that the resources belong to, such as `@notation/cloudflare/resources`. */
  provider: string;
  /** The tests of the generated resources, relative to the package. */
  tests: string[];
};
