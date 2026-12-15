import type { BaseResource } from "./resource";
import type { ResourceOperationContext } from "./resource-operation";
import type { CredentialMarker } from "./credential";
import type { BaseCredentialSource } from "./credential-source";
import { forEachOutputRef, isCredentialRef } from "./output-ref";
import type { OptionalIfAllPropertiesOptional } from "./types";

export type StatelessDeployContext = {
  credential(marker: CredentialMarker): Promise<unknown>;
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
const drivers = new WeakMap<BaseResource, StatelessDeploy<{}> | "source">();

export function statelessDriver(resource: BaseResource) {
  return drivers.get(resource);
}

class StatelessResource<R extends BaseResource> {
  readonly #resource: R;
  readonly outputRef: R["outputRef"];

  constructor(resource: R, driver: StatelessDeploy<R["output"]> | "source") {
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
  get credentials(): R["credentials"] {
    return this.#resource.credentials;
  }
  get output(): R["output"] {
    return this.#resource.output;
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
