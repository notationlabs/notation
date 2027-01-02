import * as v from "valibot";
import { optionalPackage } from "src/resources/utils/optional-package";

const values = (
  await optionalPackage(
    "auto-scaling",
    () => import("@notation/blueprints-aws-auto-scaling/auto-scaling-group"),
  )
).values;

/** The launch template, instance types and purchase options of a group. */
export const mixedInstancesPolicy = v.strictObject({
  /** One or more launch templates and the instance types (overrides) that are used to launch EC2 instances to fulfill the configured capacities. */
  LaunchTemplate: v.strictObject({
    /** The launch template. */
    LaunchTemplateSpecification: v.strictObject({
      /**
       * The ID of the launch template.
       *
       * Constraint: 1 to 255 characters, matching ^[\u0020-\uD7FF\uE000-\uFFFD\uD800\uDC00-\uDBFF\uDFFF\r\n\t]*$
       */
      LaunchTemplateId: v.string(),
      /**
       * The version number, $Latest, or $Default.
       *
       * Constraint: 1 to 255 characters, matching ^[\u0020-\uD7FF\uE000-\uFFFD\uD800\uDC00-\uDBFF\uDFFF\r\n\t]*$
       */
      Version: v.optional(v.string()),
    }),
    /** Any properties that you specify override the same properties in the launch template. */
    Overrides: v.optional(
      v.array(
        v.strictObject({
          /**
           * The instance type, such as m3.xlarge.
           *
           * Constraint: 1 to 255 characters, matching ^[\u0020-\uD7FF\uE000-\uFFFD\uD800\uDC00-\uDBFF\uDFFF\r\n\t]*$
           */
          InstanceType: v.optional(v.string()),
          /**
           * If you provide a list of instance types to use, you can specify the number of capacity units provided by each instance type in terms of virtual CPUs, memory, storage, throughput, or other relative performance characteristic.
           *
           * Constraint: 1 to 32 characters, matching ^[\u0020-\uD7FF\uE000-\uFFFD\uD800\uDC00-\uDBFF\uDFFF\r\n\t]*$
           */
          WeightedCapacity: v.optional(v.string()),
          /** Provides a launch template for the specified instance type or set of instance requirements. */
          LaunchTemplateSpecification: v.optional(
            v.strictObject({
              /**
               * The ID of the launch template.
               *
               * Constraint: 1 to 255 characters, matching ^[\u0020-\uD7FF\uE000-\uFFFD\uD800\uDC00-\uDBFF\uDFFF\r\n\t]*$
               */
              LaunchTemplateId: v.string(),
              /**
               * The version number, $Latest, or $Default.
               *
               * Constraint: 1 to 255 characters, matching ^[\u0020-\uD7FF\uE000-\uFFFD\uD800\uDC00-\uDBFF\uDFFF\r\n\t]*$
               */
              Version: v.optional(v.string()),
            }),
          ),
          /** The instance requirements. */
          InstanceRequirements: v.optional(
            v.strictObject({
              /** The minimum and maximum number of vCPUs for an instance type. */
              VCpuCount: v.strictObject({
                /**
                 * The minimum number of vCPUs.
                 *
                 * Constraint: at least 0
                 */
                Min: v.pipe(v.number(), v.integer()),
                /**
                 * The maximum number of vCPUs.
                 *
                 * Constraint: at least 0
                 */
                Max: v.optional(v.pipe(v.number(), v.integer())),
              }),
              /** The minimum and maximum instance memory size for an instance type, in MiB. */
              MemoryMiB: v.strictObject({
                /**
                 * The memory minimum in MiB.
                 *
                 * Constraint: at least 0
                 */
                Min: v.pipe(v.number(), v.integer()),
                /**
                 * The memory maximum in MiB.
                 *
                 * Constraint: at least 0
                 */
                Max: v.optional(v.pipe(v.number(), v.integer())),
              }),
              /** Lists which specific CPU manufacturers to include. */
              CpuManufacturers: v.optional(
                v.array(
                  v.picklist(
                    values[
                      "MixedInstancesPolicy.LaunchTemplate.Overrides[].InstanceRequirements.CpuManufacturers"
                    ],
                  ),
                ),
              ),
              /** The minimum and maximum amount of memory per vCPU for an instance type, in GiB. */
              MemoryGiBPerVCpu: v.optional(
                v.strictObject({
                  /**
                   * The memory minimum in GiB.
                   *
                   * Constraint: at least 0
                   */
                  Min: v.optional(v.number()),
                  /**
                   * The memory maximum in GiB.
                   *
                   * Constraint: at least 0
                   */
                  Max: v.optional(v.number()),
                }),
              ),
              /**
               * The instance types to exclude.
               *
               * Constraint: 0 to 400 entries, each entry 1 to 30 characters, each entry matching ^[a-zA-Z0-9\.\*\-]+$
               */
              ExcludedInstanceTypes: v.optional(v.array(v.string())),
              /** Indicates whether current or previous generation instance types are included. */
              InstanceGenerations: v.optional(
                v.array(
                  v.picklist(
                    values[
                      "MixedInstancesPolicy.LaunchTemplate.Overrides[].InstanceRequirements.InstanceGenerations"
                    ],
                  ),
                ),
              ),
              /**
               * [Price protection] The price protection threshold for Spot Instances, as a percentage higher than an identified Spot price.
               *
               * Constraint: at least 0
               */
              SpotMaxPricePercentageOverLowestPrice: v.optional(
                v.pipe(v.number(), v.integer()),
              ),
              /**
               * [Price protection] The price protection threshold for Spot Instances, as a percentage of an identified On-Demand price.
               *
               * Constraint: at least 0
               */
              MaxSpotPriceAsPercentageOfOptimalOnDemandPrice: v.optional(
                v.pipe(v.number(), v.integer()),
              ),
              /**
               * [Price protection] The price protection threshold for On-Demand Instances, as a percentage higher than an identified On-Demand price.
               *
               * Constraint: at least 0
               */
              OnDemandMaxPricePercentageOverLowestPrice: v.optional(
                v.pipe(v.number(), v.integer()),
              ),
              /** Indicates whether bare metal instance types are included, excluded, or required. */
              BareMetal: v.optional(
                v.picklist(
                  values[
                    "MixedInstancesPolicy.LaunchTemplate.Overrides[].InstanceRequirements.BareMetal"
                  ],
                ),
              ),
              /** Indicates whether burstable performance instance types are included, excluded, or required. */
              BurstablePerformance: v.optional(
                v.picklist(
                  values[
                    "MixedInstancesPolicy.LaunchTemplate.Overrides[].InstanceRequirements.BurstablePerformance"
                  ],
                ),
              ),
              /** Indicates whether instance types must provide On-Demand Instance hibernation support. */
              RequireHibernateSupport: v.optional(v.boolean()),
              /** The minimum and maximum number of network interfaces for an instance type. */
              NetworkInterfaceCount: v.optional(
                v.strictObject({
                  /**
                   * The minimum number of network interfaces.
                   *
                   * Constraint: at least 0
                   */
                  Min: v.optional(v.pipe(v.number(), v.integer())),
                  /**
                   * The maximum number of network interfaces.
                   *
                   * Constraint: at least 0
                   */
                  Max: v.optional(v.pipe(v.number(), v.integer())),
                }),
              ),
              /** Indicates whether instance types with instance store volumes are included, excluded, or required. */
              LocalStorage: v.optional(
                v.picklist(
                  values[
                    "MixedInstancesPolicy.LaunchTemplate.Overrides[].InstanceRequirements.LocalStorage"
                  ],
                ),
              ),
              /** Indicates the type of local storage that is required. */
              LocalStorageTypes: v.optional(
                v.array(
                  v.picklist(
                    values[
                      "MixedInstancesPolicy.LaunchTemplate.Overrides[].InstanceRequirements.LocalStorageTypes"
                    ],
                  ),
                ),
              ),
              /** The minimum and maximum total local storage size for an instance type, in GB. */
              TotalLocalStorageGB: v.optional(
                v.strictObject({
                  /**
                   * The storage minimum in GB.
                   *
                   * Constraint: at least 0
                   */
                  Min: v.optional(v.number()),
                  /**
                   * The storage maximum in GB.
                   *
                   * Constraint: at least 0
                   */
                  Max: v.optional(v.number()),
                }),
              ),
              /** The minimum and maximum baseline bandwidth performance for an instance type, in Mbps. */
              BaselineEbsBandwidthMbps: v.optional(
                v.strictObject({
                  /**
                   * The minimum value in Mbps.
                   *
                   * Constraint: at least 0
                   */
                  Min: v.optional(v.pipe(v.number(), v.integer())),
                  /**
                   * The maximum value in Mbps.
                   *
                   * Constraint: at least 0
                   */
                  Max: v.optional(v.pipe(v.number(), v.integer())),
                }),
              ),
              /** Lists the accelerator types that must be on an instance type. */
              AcceleratorTypes: v.optional(
                v.array(
                  v.picklist(
                    values[
                      "MixedInstancesPolicy.LaunchTemplate.Overrides[].InstanceRequirements.AcceleratorTypes"
                    ],
                  ),
                ),
              ),
              /** The minimum and maximum number of accelerators (GPUs, FPGAs, or Amazon Web Services Inferentia chips) for an instance type. */
              AcceleratorCount: v.optional(
                v.strictObject({
                  /**
                   * The minimum value.
                   *
                   * Constraint: at least 0
                   */
                  Min: v.optional(v.pipe(v.number(), v.integer())),
                  /**
                   * The maximum value.
                   *
                   * Constraint: at least 0
                   */
                  Max: v.optional(v.pipe(v.number(), v.integer())),
                }),
              ),
              /** Indicates whether instance types must have accelerators by specific manufacturers. */
              AcceleratorManufacturers: v.optional(
                v.array(
                  v.picklist(
                    values[
                      "MixedInstancesPolicy.LaunchTemplate.Overrides[].InstanceRequirements.AcceleratorManufacturers"
                    ],
                  ),
                ),
              ),
              /** Lists the accelerators that must be on an instance type. */
              AcceleratorNames: v.optional(
                v.array(
                  v.picklist(
                    values[
                      "MixedInstancesPolicy.LaunchTemplate.Overrides[].InstanceRequirements.AcceleratorNames"
                    ],
                  ),
                ),
              ),
              /** The minimum and maximum total memory size for the accelerators on an instance type, in MiB. */
              AcceleratorTotalMemoryMiB: v.optional(
                v.strictObject({
                  /**
                   * The memory minimum in MiB.
                   *
                   * Constraint: at least 0
                   */
                  Min: v.optional(v.pipe(v.number(), v.integer())),
                  /**
                   * The memory maximum in MiB.
                   *
                   * Constraint: at least 0
                   */
                  Max: v.optional(v.pipe(v.number(), v.integer())),
                }),
              ),
              /** The minimum and maximum amount of network bandwidth, in gigabits per second (Gbps). */
              NetworkBandwidthGbps: v.optional(
                v.strictObject({
                  /**
                   * The minimum amount of network bandwidth, in gigabits per second (Gbps).
                   *
                   * Constraint: at least 0
                   */
                  Min: v.optional(v.number()),
                  /**
                   * The maximum amount of network bandwidth, in gigabits per second (Gbps).
                   *
                   * Constraint: at least 0
                   */
                  Max: v.optional(v.number()),
                }),
              ),
              /**
               * The instance types to apply your specified attributes against.
               *
               * Constraint: 0 to 400 entries, each entry 1 to 30 characters, each entry matching ^[a-zA-Z0-9\.\*\-]+$
               */
              AllowedInstanceTypes: v.optional(v.array(v.string())),
              /** The baseline performance factors for the instance requirements. */
              BaselinePerformanceFactors: v.optional(
                v.strictObject({
                  /** The CPU performance to consider, using an instance family as the baseline reference. */
                  Cpu: v.optional(
                    v.strictObject({
                      /** Specify an instance family to use as the baseline reference for CPU performance. */
                      References: v.optional(
                        v.array(
                          v.strictObject({
                            /** The instance family to use as a baseline reference. */
                            InstanceFamily: v.optional(v.string()),
                          }),
                        ),
                      ),
                    }),
                  ),
                }),
              ),
            }),
          ),
          /**
           * The ID of the Amazon Machine Image (AMI) to use for instances launched with this override.
           *
           * Constraint: 5 to 21 characters, matching ^ami-[a-z0-9]{1,17}$
           */
          ImageId: v.optional(v.string()),
        }),
      ),
    ),
  }),
  /** The instances distribution. */
  InstancesDistribution: v.optional(
    v.strictObject({
      /**
       * The allocation strategy to apply to your On-Demand Instances when they are launched.
       *
       * Constraint: matching ^[\u0020-\uD7FF\uE000-\uFFFD\uD800\uDC00-\uDBFF\uDFFF\r\n\t]*$
       */
      OnDemandAllocationStrategy: v.optional(v.string()),
      /** The minimum amount of the Auto Scaling group's capacity that must be fulfilled by On-Demand Instances. */
      OnDemandBaseCapacity: v.optional(v.pipe(v.number(), v.integer())),
      /** Controls the percentages of On-Demand Instances and Spot Instances for your additional capacity beyond OnDemandBaseCapacity. */
      OnDemandPercentageAboveBaseCapacity: v.optional(
        v.pipe(v.number(), v.integer()),
      ),
      /**
       * The allocation strategy to apply to your Spot Instances when they are launched.
       *
       * Constraint: matching ^[\u0020-\uD7FF\uE000-\uFFFD\uD800\uDC00-\uDBFF\uDFFF\r\n\t]*$
       */
      SpotAllocationStrategy: v.optional(v.string()),
      /** The number of Spot Instance pools across which to allocate your Spot Instances. */
      SpotInstancePools: v.optional(v.pipe(v.number(), v.integer())),
      /**
       * The maximum price per unit hour that you are willing to pay for a Spot Instance.
       *
       * Constraint: 0 to 255 characters
       */
      SpotMaxPrice: v.optional(v.string()),
    }),
  ),
});

export type MixedInstancesPolicy = v.InferOutput<typeof mixedInstancesPolicy>;
