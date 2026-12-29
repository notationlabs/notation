import type { BaseResource } from "./resource";
import { getActiveResourceCollection } from "./resource-collection";
import type { ResourceOperationContext } from "./resource-operation";
import type { CredentialMarker } from "./credential";
import type { BaseCredentialSource } from "./credential-source";
import {
  forEachOutputRef,
  isCredentialRef,
  isPlainObject,
  type CredentialRef,
} from "./output-ref";
import type { OptionalIfAllPropertiesOptional } from "./types";

export type StatelessDeployContext = {
  credential(marker: CredentialMarker): Promise<unknown>;
  initialiseSecret(
    ref: CredentialRef<string>,
    generate: Generator,
  ): Promise<unknown>;
  until<T>(
    read: () => Promise<T>,
    confirmed?: (result: T) => boolean,
    retryAfterMs?: number,
  ): Promise<T>;
  change<T>(
    kind: "create" | "update",
    write: (context?: ResourceOperationContext) => Promise<T>,
  ): Promise<T>;
};

type StatelessDeploy<O> = (context: StatelessDeployContext) => Promise<O>;
type SourceWriter = {
  deferred?: boolean;
  initialise(
    context: StatelessDeployContext,
    generate: Generator,
  ): Promise<void>;
  input?: CredentialRef;
  write(
    context: StatelessDeployContext,
    loadInput: () => Promise<unknown>,
  ): Promise<void>;
};
const drivers = new WeakMap<
  BaseResource,
  StatelessDeploy<{}> | "source" | SourceWriter
>();

export function statelessDriver(resource: BaseResource) {
  return drivers.get(resource);
}

class StatelessResource<R extends BaseResource> {
  readonly #resource: R;
  readonly outputRef: R["outputRef"];

  constructor(
    resource: R,
    driver: StatelessDeploy<R["output"]> | "source" | SourceWriter,
  ) {
    this.#resource = resource;
    this.outputRef = resource.outputRef.bind(resource);
    drivers.set(resource, driver);
  }

  static unwrap<T extends BaseResource>(dependency: StatelessResource<T>): T {
    if (!(dependency instanceof StatelessResource)) {
      throw new Error("Expected a stateless dependency");
    }

    return dependency.#resource;
  }

  get id() {
    return this.#resource.id;
  }
  get type(): R["type"] {
    return this.#resource.type;
  }
  useId(id: string) {
    return this.#resource.useId(id);
  }
  get credentials(): R["credentials"] {
    return this.#resource.credentials;
  }
  get output(): R["output"] {
    return this.#resource.output;
  }
}

type Generator = () => string;
export type SecretInput =
  | { initialValue?: Generator | CredentialRef<string>; value?: never }
  | { value: CredentialRef<string>; initialValue?: never };

type StringSource = BaseCredentialSource & {
  credentials: { value: CredentialRef<string> };
};

/** Writes during deployment only. Loading a credential never runs the writer. */
export class StatelessSecret<
  R extends StringSource = StringSource,
> extends StatelessResource<R> {
  readonly #collection = getActiveResourceCollection();
  readonly #claim: () => void;
  #input?: Generator | CredentialRef<string>;
  #sealed = false;

  constructor(
    source: R,
    {
      config,
      claim,
      write,
    }: {
      config: SecretInput;
      claim: () => void;
      write: SourceWriter["write"];
    },
  ) {
    const { value, initialValue } = config;
    const input = value ?? initialValue;

    if (
      value !== undefined &&
      (initialValue !== undefined || !isCredentialRef(value))
    ) {
      throw new Error(
        `${source.id}: value requires a credential reference and excludes initialValue`,
      );
    }

    if (
      input !== undefined &&
      typeof input !== "function" &&
      !isCredentialRef(input)
    ) {
      throw new Error(
        `${source.id}: initialValue requires a generator or credential reference`,
      );
    }

    super(source, {
      input: isCredentialRef(input) ? input : undefined,
      initialise: (context, generate) => write(context, async () => generate()),
      write: async (context, loadInput) => {
        this.#sealed = true;
        const producer = this.#input;

        if (!producer) {
          throw new Error(
            `${source.id} has no credential producer. Set initialValue or value, or contribute an initializer.`,
          );
        }

        await write(
          context,
          typeof producer === "function" ? async () => producer() : loadInput,
        );
      },
    });
    this.#claim = claim;
    this.#input = input;

    if (input !== undefined) claim();
  }

  assertUnclaimed() {
    if (this.#sealed || this.#input)
      throw new Error(`${this.id} already has a credential producer`);
  }

  /** Reserves initialisation for the consuming resource's first deployment. */
  defer() {
    this.assertUnclaimed();
    this.#claim();
    const ref = this.credentials.value;
    const driver = statelessDriver(ref.resource);
    if (typeof driver !== "object")
      throw new Error("Expected a writable secret");
    driver.deferred = true;
    return ref;
  }

  /** Supplies a generator to the writer without adding it to the source's params. */
  contribute(input: { initialValue: Generator }) {
    if (this.#sealed) {
      throw new Error(
        `Cannot contribute to ${this.id} after deployment has started`,
      );
    }

    if (
      this.#collection?.closed ||
      this.#collection !== getActiveResourceCollection()
    ) {
      throw new Error(
        `Cannot contribute to ${this.id} outside its resource collection`,
      );
    }

    if (
      !isPlainObject(input) ||
      Object.keys(input).some((key) => key !== "initialValue") ||
      typeof input.initialValue !== "function"
    ) {
      throw new Error(
        `${this.id}: contribute accepts only an initialValue generator`,
      );
    }

    const driver = statelessDriver(this.credentials.value.resource);
    if (
      this.#input !== undefined ||
      (typeof driver === "object" && driver.deferred)
    ) {
      throw new Error(`${this.id} already has a credential producer`);
    }

    this.#claim();
    this.#input = input.initialValue;
  }
}

type Dependencies<D> = {
  [K in keyof D]: StatelessResource<Extract<D[K], BaseResource>>;
};

type Identity = { name: string; owner: string };
export type StatelessOptions<
  R extends BaseResource,
  K extends keyof R["config"],
  Named extends boolean,
> = OptionalIfAllPropertiesOptional<
  "config",
  Pick<R["config"], K> & { [P in Exclude<keyof R["config"], K>]?: never }
> &
  OptionalIfAllPropertiesOptional<
    "dependencies",
    Dependencies<R["dependencies"]>
  > &
  (Named extends true ? Identity : {});

export function stateless<
  R extends BaseResource,
  K extends keyof R["config"] & string,
  Named extends boolean = false,
>(
  Source: new (id: string, options: any) => R,
  definition: {
    config: readonly K[] & ({} extends Omit<R["config"], K> ? unknown : never);
    named?: Named;
    deploy: [R] extends [BaseCredentialSource]
      ? "source"
      : (
          resource: R,
          context: StatelessDeployContext,
          options: StatelessOptions<R, K, Named>,
        ) => Promise<R["output"]>;
  },
): new (
  id: string,
  options: StatelessOptions<R, K, Named>,
) => StatelessResource<R> {
  return class extends StatelessResource<R> {
    constructor(id: string, options: StatelessOptions<R, K, Named>) {
      for (const key of Object.keys(options)) {
        if (key === "config" || key === "dependencies") continue;

        if (definition.named && (key === "name" || key === "owner")) continue;
        throw new Error(`Unsupported stateless option: ${key}`);
      }

      for (const key of Object.keys(options.config ?? {})) {
        if (!definition.config.some((field) => field === key)) {
          throw new Error(`Cannot observe ${key} on ${id}`);
        }
      }

      const dependencies = Object.fromEntries(
        Object.entries(options.dependencies ?? {}).map(([key, dependency]) => [
          key,
          StatelessResource.unwrap(
            dependency as StatelessResource<BaseResource>,
          ),
        ]),
      );
      const resource = new Source(id, { config: options.config, dependencies });

      for (const [key, input] of Object.entries(options.config ?? {})) {
        if (resource.schema[key]?.sensitive) continue;

        forEachOutputRef(input, (ref) => {
          if (isCredentialRef(ref)) {
            throw new Error(
              `${id}.${key} does not accept credentials in stateless deployments`,
            );
          }
        });
      }

      const { deploy } = definition;
      super(
        resource,
        deploy === "source"
          ? deploy
          : (context) => deploy(resource, context, options),
      );
    }
  };
}

export type { StatelessResource };
