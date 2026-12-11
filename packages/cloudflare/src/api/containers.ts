import * as v from "valibot";
import {
  Containers,
  type GetApplicationOutput,
} from "@notation/blueprints-cloudflare/containers";
import {
  values,
  type ApplicationConstraintsJurisdiction,
  type ApplicationConstraintsRegions,
} from "@notation/blueprints-cloudflare/containers/application";
import { apiToken } from "./client";

/**
 * The client of Cloudflare Containers. It reads the API token before each
 * call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message that
 * says which token deploy needs.
 */
export const containers = new Containers({ token: apiToken });

// Cloudflare rejects a configuration with a key it doesn't know, so the
// object is strict and a misspelt key fails before the request.
export const configurationSchema = v.pipe(
  v.strictObject({
    /**
     * Pin the image by its digest, such as `registry.cloudflare.com/<account>/app@sha256:...`.
     * A rollout starts only when `Configuration` changes, so pushing a new image
     * under the same tag starts no rollout. A `ContainerImage`'s
     * `outputRef("Image")` is pinned by its digest. When it is placed here, the
     * application depends on the image, and a new image starts a rollout.
     */
    image: v.string(),
    instance_type: v.optional(
      v.picklist(values["configuration.instance_type"]),
    ),
    vcpu: v.optional(
      v.pipe(
        v.number(),
        v.minValue(
          1,
          "Cloudflare refuses vcpu below 1. Set instance_type for a smaller instance",
        ),
      ),
    ),
    memory_mib: v.optional(v.number()),
    /**
     * The disk size of each instance, in MB. It can only be set with `vcpu`
     * and `memory_mib`, because an instance type sets its own disk size.
     * Without `disk`, custom sizes get 2000 MB. Cloudflare refuses a size
     * below 512 MB or above the account's limit, which is 20000 MB by default.
     */
    disk: v.optional(
      v.strictObject({
        size_mb: v.pipe(
          v.number(),
          v.integer(),
          v.minValue(512, "Cloudflare refuses a disk size below 512 MB"),
        ),
      }),
    ),
    /**
     * Don't put secrets here. The values are stored as plain text in state and
     * shown in plan output.
     */
    environment_variables: v.optional(
      v.array(v.strictObject({ name: v.string(), value: v.string() })),
    ),
    network: v.optional(
      v.strictObject({
        /** `predefined` makes the container public, and can't be combined with `mode: "private"`. */
        assign_ipv4: v.optional(
          v.picklist(values["configuration.network.assign_ipv4"]),
        ),
        assign_ipv6: v.optional(
          v.picklist(values["configuration.network.assign_ipv6"]),
        ),
        /** Cloudflare can't change the mode of an existing application. */
        mode: v.optional(v.picklist(values["configuration.network.mode"])),
      }),
    ),
  }),
  v.check(
    (configuration) =>
      configuration.instance_type === undefined ||
      (configuration.vcpu === undefined &&
        configuration.memory_mib === undefined),
    "Set either instance_type, or vcpu and memory_mib, not both",
  ),
  // Cloudflare refuses `disk` next to an instance type in a create, and a
  // rollout accepts it and ignores it, as the blueprint
  // `cloudflare/containers/application` 1.3.0 records.
  v.check(
    (configuration) =>
      configuration.disk === undefined ||
      configuration.instance_type === undefined,
    "Set disk only with vcpu and memory_mib. An instance type sets its own disk size",
  ),
  // The blueprint `cloudflare/containers/application` 1.3.0 records that a
  // create with `disk` but without `vcpu` or `memory_mib` is refused with 400
  // 1602, by an error that names the vCPU or the memory, not the disk. A
  // rollout takes the missing sizes from the application's current ones. It
  // is refused when they are the defaults, but accepted when they are custom
  // sizes: it applies the disk and silently keeps the old `vcpu` and
  // `memory_mib`, which the config no longer sets. So the check stays.
  v.check(
    (configuration) =>
      configuration.disk === undefined ||
      (configuration.vcpu !== undefined &&
        configuration.memory_mib !== undefined),
    "Set disk only with vcpu and memory_mib",
  ),
);

export type ContainerConfiguration = v.InferOutput<typeof configurationSchema>;

type Region = ApplicationConstraintsRegions;

const JURISDICTION_REGIONS: Record<
  ApplicationConstraintsJurisdiction,
  readonly Region[]
> = {
  eu: ["EEUR", "WEUR"],
  us: ["ENAM", "WNAM"],
  fedramp: ["ENAM", "WNAM"],
};

export const constraintsSchema = v.pipe(
  v.strictObject({
    /**
     * The regions where the containers can run, such as `["WEUR", "EEUR"]`.
     * `ME`, `OC` and `AFR` have limited capacity. Cloudflare refuses a list
     * of only these regions unless the account has the capability for them.
     */
    regions: v.optional(
      v.pipe(
        v.array(v.picklist(values["constraints.regions"])),
        v.nonEmpty("Set at least one region, or leave regions out"),
      ),
    ),
    /**
     * Keeps the containers in a compliance boundary: `eu` runs them in
     * `EEUR` and `WEUR`, and `us` and `fedramp` run them in `ENAM` and `WNAM`.
     */
    jurisdiction: v.optional(v.picklist(values["constraints.jurisdiction"])),
  }),
  v.forward(
    v.check(({ regions, jurisdiction }) => {
      if (regions === undefined || jurisdiction === undefined) return true;
      const allowed = JURISDICTION_REGIONS[jurisdiction];
      return regions.every((region) => allowed.includes(region));
    }, "Each region must be in the jurisdiction: eu has EEUR and WEUR, and us and fedramp have ENAM and WNAM"),
    ["regions"],
  ),
);

export type ContainerConstraints = v.InferOutput<typeof constraintsSchema>;

type ApplicationConstraints = ContainerConstraints & { tiers: number[] };

/**
 * Returns the `constraints` of a request, as Wrangler builds them: with
 * `tiers: [1, 2]` when its config sets no tiers. Wrangler sends the whole
 * object in each update, so an update without `regions` or `jurisdiction`
 * removes them. `undefined` gives the constraints that Wrangler sends for a
 * config with none.
 */
export function applicationConstraints(
  constraints: ContainerConstraints | undefined,
): ApplicationConstraints {
  return { tiers: [1, 2], ...constraints };
}

/**
 * Returns the regions and the jurisdiction of an application's constraints,
 * or `undefined` if it has neither. `tiers` is left out, because notation
 * always sends the same tiers.
 */
export function readConstraints(
  constraints: GetApplicationOutput["constraints"],
): ContainerConstraints | undefined {
  const regions = constraints?.regions?.length
    ? constraints.regions
    : undefined;
  const jurisdiction = constraints?.jurisdiction ?? undefined;
  if (!regions && !jurisdiction) return undefined;
  return {
    ...(regions && { regions }),
    ...(jurisdiction && { jurisdiction }),
  };
}

// The values that Cloudflare gives an application whose configuration leaves
// the key out. They are those of the `lite` instance type, and the disk size
// is also that of custom sizes without `disk`.
const DEFAULT_INSTANCE_TYPE = "lite";
const DEFAULT_VCPU = 0.0625;
const DEFAULT_MEMORY_MIB = 256;
const DEFAULT_DISK_MB = 2000;

/**
 * Returns the rollout target that gives the application `desired`, as a
 * create with `desired` would. Cloudflare merges the target with the current
 * configuration, so for each key of `previous` that `desired` leaves out,
 * the target sets the value that clears it:
 *
 * - `environment_variables: []` removes the variables. Cloudflare refuses
 *   `null` for every key.
 * - `network: {}` sets the defaults. Cloudflare replaces `network` as a
 *   whole, so a key removed inside it needs nothing.
 * - With no instance type, `vcpu` or `memory_mib` left, `instance_type:
 *   "lite"` sets the defaults. Cloudflare refuses `vcpu` below 1 without an
 *   instance type, so the defaults can't be sent as `vcpu` and `memory_mib`.
 * - A removed `vcpu` or `memory_mib` next to the other gets its default.
 * - An instance type also sets the disk size, and a later `vcpu` and
 *   `memory_mib` keep it. So a target that replaces an instance type with
 *   them, or that removes `disk`, sets the default disk size. With no size
 *   left, `instance_type: "lite"` also sets the default disk size.
 */
export function rolloutTarget(
  previous: ContainerConfiguration | undefined,
  desired: ContainerConfiguration,
): ContainerConfiguration {
  const target: ContainerConfiguration = { ...desired };
  if (!previous) return target;
  if (previous.environment_variables && !desired.environment_variables) {
    target.environment_variables = [];
  }
  if (previous.network && !desired.network) target.network = {};
  if (desired.instance_type !== undefined) return target;
  const hadSize =
    previous.instance_type !== undefined ||
    previous.vcpu !== undefined ||
    previous.memory_mib !== undefined;
  if (desired.vcpu === undefined && desired.memory_mib === undefined) {
    if (hadSize) target.instance_type = DEFAULT_INSTANCE_TYPE;
    return target;
  }
  if (previous.vcpu !== undefined && desired.vcpu === undefined) {
    target.vcpu = DEFAULT_VCPU;
  }
  if (previous.memory_mib !== undefined && desired.memory_mib === undefined) {
    target.memory_mib = DEFAULT_MEMORY_MIB;
  }
  if (
    desired.disk === undefined &&
    (previous.instance_type !== undefined || previous.disk !== undefined)
  ) {
    target.disk = { size_mb: DEFAULT_DISK_MB };
  }
  return target;
}

/**
 * The network mode that Cloudflare gives a configuration. Without `mode`, an
 * assigned IP makes the mode `public`.
 */
export function networkMode(
  configuration: ContainerConfiguration,
): "private" | "public" {
  const network = configuration.network;
  if (network?.mode) return network.mode;
  return network?.assign_ipv4 === "predefined" ||
    network?.assign_ipv6 === "predefined"
    ? "public"
    : "private";
}

// The rules that Cloudflare checks when it validates an application's name.
export const applicationNameSchema = v.pipe(
  v.string(),
  v.nonEmpty("An application name must not be empty"),
  v.maxBytes(253, "An application name must be at most 253 bytes"),
  v.check(
    (name) => !/^[-0-9]/.test(name),
    "An application name must not start with a dash or a digit",
  ),
  v.check(
    (name) => !name.endsWith("-"),
    "An application name must not end with a dash",
  ),
  v.check(
    (name) => !name.includes("--"),
    "An application name must not contain two consecutive dashes",
  ),
);
