import * as v from "valibot";
import { optionalPackage } from "src/resources/utils/optional-package";

const values = (
  await optionalPackage(
    "ec2",
    () => import("@notation/blueprints-aws-ec2/launch-template-version"),
  )
).values;

/**
 * What a launch template sets for an instance. It refuses members that it
 * doesn't list. `UserData` can hold secrets, so the resources have a param of
 * its own for it, which deploy protects as a whole.
 */
export const launchTemplateData = v.strictObject({
  /** Indicates whether the instance is optimized for Amazon EBS I/O. */
  EbsOptimized: v.optional(v.boolean()),
  /** The name or Amazon Resource Name (ARN) of an IAM instance profile. */
  IamInstanceProfile: v.optional(
    v.strictObject({
      /** The Amazon Resource Name (ARN) of the instance profile. */
      Arn: v.optional(v.string()),
      /** The name of the instance profile. */
      Name: v.optional(v.string()),
    }),
  ),
  /** The block device mapping. */
  BlockDeviceMappings: v.optional(
    v.array(
      v.strictObject({
        /** The device name (for example, /dev/sdh or xvdh). */
        DeviceName: v.optional(v.string()),
        /** The virtual device name (ephemeralN). */
        VirtualName: v.optional(v.string()),
        /** Parameters used to automatically set up EBS volumes when the instance is launched. */
        Ebs: v.optional(
          v.strictObject({
            /** Indicates whether the EBS volume is encrypted. */
            Encrypted: v.optional(v.boolean()),
            /** Indicates whether the EBS volume is deleted on instance termination. */
            DeleteOnTermination: v.optional(v.boolean()),
            /** The number of I/O operations per second (IOPS). */
            Iops: v.optional(v.pipe(v.number(), v.integer())),
            /** Identifier (key ID, key alias, key ARN, or alias ARN) of the customer managed KMS key to use for EBS encryption. */
            KmsKeyId: v.optional(v.string()),
            /** The ID of the snapshot. */
            SnapshotId: v.optional(v.string()),
            /** The size of the volume, in GiBs. */
            VolumeSize: v.optional(v.pipe(v.number(), v.integer())),
            /** The volume type. */
            VolumeType: v.optional(
              v.picklist(
                values[
                  "LaunchTemplateData.BlockDeviceMappings[].Ebs.VolumeType"
                ],
              ),
            ),
            /** The throughput to provision for a gp3 or gp3a volume, with a maximum of 2,000 MiB/s. */
            Throughput: v.optional(v.pipe(v.number(), v.integer())),
            /** Specifies the Amazon EBS Provisioned Rate for Volume Initialization (volume initialization rate), in MiB/s, at which to download the snapshot blocks from Amazon S3 to the volume. */
            VolumeInitializationRate: v.optional(
              v.pipe(v.number(), v.integer()),
            ),
            /** The index of the EBS card. */
            EbsCardIndex: v.optional(v.pipe(v.number(), v.integer())),
            /** The Multi-Availability Zone configuration for the volume. */
            MultiAvailabilityZoneConfiguration: v.optional(
              v.strictObject({
                /** The type of Multi-Availability Zone configuration for the volume. */
                ConfigurationType: v.optional(
                  v.picklist(
                    values[
                      "LaunchTemplateData.BlockDeviceMappings[].Ebs.MultiAvailabilityZoneConfiguration.ConfigurationType"
                    ],
                  ),
                ),
                /** The standby Availability Zone for the Multi-Availability Zone volume. */
                StandbyAvailabilityZones: v.optional(
                  v.array(
                    v.strictObject({
                      /** The name of the standby Availability Zone. */
                      AvailabilityZone: v.optional(v.string()),
                      /** The ID of the standby Availability Zone. */
                      AvailabilityZoneId: v.optional(v.string()),
                    }),
                  ),
                ),
              }),
            ),
          }),
        ),
        /** To omit the device from the block device mapping, specify an empty string. */
        NoDevice: v.optional(v.string()),
      }),
    ),
  ),
  /** The network interfaces for the instance. */
  NetworkInterfaces: v.optional(
    v.array(
      v.strictObject({
        /** Associates a Carrier IP address with eth0 for a new network interface. */
        AssociateCarrierIpAddress: v.optional(v.boolean()),
        /** Associates a public IPv4 address with eth0 for a new network interface. */
        AssociatePublicIpAddress: v.optional(v.boolean()),
        /** Indicates whether the network interface is deleted when the instance is terminated. */
        DeleteOnTermination: v.optional(v.boolean()),
        /** A description for the network interface. */
        Description: v.optional(v.string()),
        /** The device index for the network interface attachment. */
        DeviceIndex: v.optional(v.pipe(v.number(), v.integer())),
        /** The IDs of one or more security groups. */
        Groups: v.optional(v.array(v.string())),
        /** The type of network interface. */
        InterfaceType: v.optional(
          v.picklist(
            values["LaunchTemplateData.NetworkInterfaces[].InterfaceType"],
          ),
        ),
        /** The number of IPv6 addresses to assign to a network interface. */
        Ipv6AddressCount: v.optional(v.pipe(v.number(), v.integer())),
        /** One or more specific IPv6 addresses from the IPv6 CIDR block range of your subnet. */
        Ipv6Addresses: v.optional(
          v.array(
            v.strictObject({
              /** The IPv6 address. */
              Ipv6Address: v.optional(v.string()),
            }),
          ),
        ),
        /** The ID of the network interface. */
        NetworkInterfaceId: v.optional(v.string()),
        /** The primary private IPv4 address of the network interface. */
        PrivateIpAddress: v.optional(v.string()),
        /** One or more private IPv4 addresses. */
        PrivateIpAddresses: v.optional(
          v.array(
            v.strictObject({
              /** Indicates whether the private IPv4 address is the primary private IPv4 address. */
              Primary: v.optional(v.boolean()),
              /** The private IPv4 address. */
              PrivateIpAddress: v.optional(v.string()),
            }),
          ),
        ),
        /** The number of secondary private IPv4 addresses to assign to a network interface. */
        SecondaryPrivateIpAddressCount: v.optional(
          v.pipe(v.number(), v.integer()),
        ),
        /** The ID of the subnet for the network interface. */
        SubnetId: v.optional(v.string()),
        /** The index of the network card. */
        NetworkCardIndex: v.optional(v.pipe(v.number(), v.integer())),
        /** One or more IPv4 prefixes to be assigned to the network interface. */
        Ipv4Prefixes: v.optional(
          v.array(
            v.strictObject({
              /** The IPv4 prefix. */
              Ipv4Prefix: v.optional(v.string()),
            }),
          ),
        ),
        /** The number of IPv4 prefixes to be automatically assigned to the network interface. */
        Ipv4PrefixCount: v.optional(v.pipe(v.number(), v.integer())),
        /** One or more IPv6 prefixes to be assigned to the network interface. */
        Ipv6Prefixes: v.optional(
          v.array(
            v.strictObject({
              /** The IPv6 prefix. */
              Ipv6Prefix: v.optional(v.string()),
            }),
          ),
        ),
        /** The number of IPv6 prefixes to be automatically assigned to the network interface. */
        Ipv6PrefixCount: v.optional(v.pipe(v.number(), v.integer())),
        /** The primary IPv6 address of the network interface. */
        PrimaryIpv6: v.optional(v.boolean()),
        /** Configure ENA Express settings for your launch template. */
        EnaSrdSpecification: v.optional(
          v.strictObject({
            /** Specifies whether ENA Express is enabled for the network interface when you launch an instance. */
            EnaSrdEnabled: v.optional(v.boolean()),
            /** Contains ENA Express settings for UDP network traffic for the network interface attached to the instance. */
            EnaSrdUdpSpecification: v.optional(
              v.strictObject({
                /** Indicates whether UDP traffic uses ENA Express for your instance. */
                EnaSrdUdpEnabled: v.optional(v.boolean()),
              }),
            ),
          }),
        ),
        /** A security group connection tracking specification that enables you to set the timeout for connection tracking on an Elastic network interface. */
        ConnectionTrackingSpecification: v.optional(
          v.strictObject({
            /** Timeout (in seconds) for idle TCP connections in an established state. */
            TcpEstablishedTimeout: v.optional(v.pipe(v.number(), v.integer())),
            /** Timeout (in seconds) for idle UDP flows classified as streams which have seen more than one request-response transaction. */
            UdpStreamTimeout: v.optional(v.pipe(v.number(), v.integer())),
            /** Timeout (in seconds) for idle UDP flows that have seen traffic only in a single direction or a single request-response transaction. */
            UdpTimeout: v.optional(v.pipe(v.number(), v.integer())),
          }),
        ),
        /** The number of ENA queues to be created with the instance. */
        EnaQueueCount: v.optional(v.pipe(v.number(), v.integer())),
      }),
    ),
  ),
  /** The ID of the AMI in the format ami-0ac394d6a3example. */
  ImageId: v.optional(v.string()),
  /** The instance type. */
  InstanceType: v.optional(
    v.picklist(values["LaunchTemplateData.InstanceType"]),
  ),
  /** The name of the key pair. */
  KeyName: v.optional(v.string()),
  /** The monitoring for the instance. */
  Monitoring: v.optional(
    v.strictObject({
      /** Specify true to enable detailed monitoring. */
      Enabled: v.optional(v.boolean()),
      /** The IDs of the metric categories to associate with the instance. */
      MetricCategoryIds: v.optional(v.array(v.string())),
    }),
  ),
  /** The placement for the instance. */
  Placement: v.optional(
    v.strictObject({
      /** The Availability Zone for the instance. */
      AvailabilityZone: v.optional(v.string()),
      /** The ID of the Availability Zone for the instance. */
      AvailabilityZoneId: v.optional(v.string()),
      /** The affinity setting for an instance on a Dedicated Host. */
      Affinity: v.optional(v.picklist(["default", "host"])),
      /** The name of the placement group for the instance. */
      GroupName: v.optional(v.string()),
      /** The ID of the Dedicated Host for the instance. */
      HostId: v.optional(v.string()),
      /** The tenancy of the instance. */
      Tenancy: v.optional(
        v.picklist(values["LaunchTemplateData.Placement.Tenancy"]),
      ),
      /** The ARN of the host resource group in which to launch the instances. */
      HostResourceGroupArn: v.optional(v.string()),
      /** The number of the partition the instance should launch in. */
      PartitionNumber: v.optional(v.pipe(v.number(), v.integer())),
      /** The Group Id of a placement group. */
      GroupId: v.optional(v.string()),
    }),
  ),
  /** Indicates whether termination protection is enabled for the instance. */
  DisableApiTermination: v.optional(v.boolean()),
  /** Indicates whether an instance stops or terminates when you initiate shutdown from the instance (using the operating system command for system shutdown). */
  InstanceInitiatedShutdownBehavior: v.optional(
    v.picklist(values["LaunchTemplateData.InstanceInitiatedShutdownBehavior"]),
  ),
  /** The tags to apply to the resources that are created during instance launch. */
  TagSpecifications: v.optional(
    v.array(
      v.strictObject({
        /** The type of resource to tag. */
        ResourceType: v.optional(
          v.picklist(
            values["LaunchTemplateData.TagSpecifications[].ResourceType"],
          ),
        ),
        /** The tags to apply to the resource. */
        Tags: v.optional(
          v.array(
            v.strictObject({
              /**
               * The key of the tag.
               *
               * Constraint: Tag keys are case-sensitive and accept a maximum of 127 Unicode characters. May not begin with aws:.
               */
              Key: v.optional(v.string()),
              /**
               * The value of the tag.
               *
               * Constraint: Tag values are case-sensitive and accept a maximum of 256 Unicode characters.
               */
              Value: v.optional(v.string()),
            }),
          ),
        ),
      }),
    ),
  ),
  /** The IDs of the security groups. */
  SecurityGroupIds: v.optional(v.array(v.string())),
  /** The market (purchasing) option for the instances. */
  InstanceMarketOptions: v.optional(
    v.strictObject({
      /** The market type. */
      MarketType: v.optional(
        v.picklist(
          values["LaunchTemplateData.InstanceMarketOptions.MarketType"],
        ),
      ),
      /** The options for Spot Instances. */
      SpotOptions: v.optional(
        v.strictObject({
          /** The maximum hourly price you're willing to pay for a Spot Instance. */
          MaxPrice: v.optional(v.string()),
          /** The Spot Instance request type. */
          SpotInstanceType: v.optional(
            v.picklist(
              values[
                "LaunchTemplateData.InstanceMarketOptions.SpotOptions.SpotInstanceType"
              ],
            ),
          ),
          /** The behavior when a Spot Instance is interrupted. */
          InstanceInterruptionBehavior: v.optional(
            v.picklist(
              values[
                "LaunchTemplateData.InstanceMarketOptions.SpotOptions.InstanceInterruptionBehavior"
              ],
            ),
          ),
        }),
      ),
    }),
  ),
  /** The credit option for CPU usage of the instance. */
  CreditSpecification: v.optional(
    v.strictObject({
      /** The credit option for CPU usage of a T instance. */
      CpuCredits: v.picklist(
        values["LaunchTemplateData.CreditSpecification.CpuCredits"],
      ),
    }),
  ),
  /** The CPU options for the instance. */
  CpuOptions: v.optional(
    v.strictObject({
      /** The number of CPU cores for the instance. */
      CoreCount: v.optional(v.pipe(v.number(), v.integer())),
      /** The number of threads per CPU core. */
      ThreadsPerCore: v.optional(v.pipe(v.number(), v.integer())),
      /** Indicates whether to enable the instance for AMD SEV-SNP. */
      AmdSevSnp: v.optional(
        v.picklist(values["LaunchTemplateData.CpuOptions.AmdSevSnp"]),
      ),
      /** Indicates whether to enable the instance for nested virtualization. */
      NestedVirtualization: v.optional(
        v.picklist(
          values["LaunchTemplateData.CpuOptions.NestedVirtualization"],
        ),
      ),
    }),
  ),
  /** The Capacity Reservation targeting option. */
  CapacityReservationSpecification: v.optional(
    v.strictObject({
      /** Indicates the instance's Capacity Reservation preferences. */
      CapacityReservationPreference: v.optional(
        v.picklist(
          values[
            "LaunchTemplateData.CapacityReservationSpecification.CapacityReservationPreference"
          ],
        ),
      ),
      /** Information about the target Capacity Reservation or Capacity Reservation group. */
      CapacityReservationTarget: v.optional(
        v.strictObject({
          /** The ID of the Capacity Reservation in which to run the instance. */
          CapacityReservationId: v.optional(v.string()),
          /** The ARN of the Capacity Reservation resource group in which to run the instance. */
          CapacityReservationResourceGroupArn: v.optional(v.string()),
        }),
      ),
    }),
  ),
  /** The license configurations. */
  LicenseSpecifications: v.optional(
    v.array(
      v.strictObject({
        /** The Amazon Resource Name (ARN) of the license configuration. */
        LicenseConfigurationArn: v.optional(v.string()),
      }),
    ),
  ),
  /** Indicates whether an instance is enabled for hibernation. */
  HibernationOptions: v.optional(
    v.strictObject({
      /** If you set this parameter to true, the instance is enabled for hibernation. */
      Configured: v.optional(v.boolean()),
    }),
  ),
  /** The metadata options for the instance. */
  MetadataOptions: v.optional(
    v.strictObject({
      /** Indicates whether IMDSv2 is required. */
      HttpTokens: v.optional(
        v.picklist(values["LaunchTemplateData.MetadataOptions.HttpTokens"]),
      ),
      /** The desired HTTP PUT response hop limit for instance metadata requests. */
      HttpPutResponseHopLimit: v.optional(v.pipe(v.number(), v.integer())),
      /** Enables or disables the HTTP metadata endpoint on your instances. */
      HttpEndpoint: v.optional(
        v.picklist(values["LaunchTemplateData.MetadataOptions.HttpEndpoint"]),
      ),
      /** Enables or disables the IPv6 endpoint for the instance metadata service. */
      HttpProtocolIpv6: v.optional(
        v.picklist(
          values["LaunchTemplateData.MetadataOptions.HttpProtocolIpv6"],
        ),
      ),
      /** Set to enabled to allow access to instance tags from the instance metadata. */
      InstanceMetadataTags: v.optional(
        v.picklist(
          values["LaunchTemplateData.MetadataOptions.InstanceMetadataTags"],
        ),
      ),
    }),
  ),
  /** Indicates whether the instance is enabled for Amazon Web Services Nitro Enclaves. */
  EnclaveOptions: v.optional(
    v.strictObject({
      /** To enable the instance for Amazon Web Services Nitro Enclaves, set this parameter to true. */
      Enabled: v.optional(v.boolean()),
    }),
  ),
  /** The attributes for the instance types. */
  InstanceRequirements: v.optional(
    v.strictObject({
      /** The minimum and maximum number of vCPUs. */
      VCpuCount: v.strictObject({
        /** The minimum number of vCPUs. */
        Min: v.pipe(v.number(), v.integer()),
        /** The maximum number of vCPUs. */
        Max: v.optional(v.pipe(v.number(), v.integer())),
      }),
      /** The minimum and maximum amount of memory, in MiB. */
      MemoryMiB: v.strictObject({
        /** The minimum amount of memory, in MiB. */
        Min: v.pipe(v.number(), v.integer()),
        /** The maximum amount of memory, in MiB. */
        Max: v.optional(v.pipe(v.number(), v.integer())),
      }),
      /** The CPU manufacturers to include. */
      CpuManufacturers: v.optional(
        v.array(
          v.picklist(
            values["LaunchTemplateData.InstanceRequirements.CpuManufacturers"],
          ),
        ),
      ),
      /** The minimum and maximum amount of memory per vCPU, in GiB. */
      MemoryGiBPerVCpu: v.optional(
        v.strictObject({
          /** The minimum amount of memory per vCPU, in GiB. */
          Min: v.optional(v.number()),
          /** The maximum amount of memory per vCPU, in GiB. */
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
              "LaunchTemplateData.InstanceRequirements.InstanceGenerations"
            ],
          ),
        ),
      ),
      /** [Price protection] The price protection threshold for Spot Instances, as a percentage higher than an identified Spot price. */
      SpotMaxPricePercentageOverLowestPrice: v.optional(
        v.pipe(v.number(), v.integer()),
      ),
      /** [Price protection] The price protection threshold for On-Demand Instances, as a percentage higher than an identified On-Demand price. */
      OnDemandMaxPricePercentageOverLowestPrice: v.optional(
        v.pipe(v.number(), v.integer()),
      ),
      /** Indicates whether bare metal instance types must be included, excluded, or required. */
      BareMetal: v.optional(
        v.picklist(values["LaunchTemplateData.InstanceRequirements.BareMetal"]),
      ),
      /** Indicates whether burstable performance T instance types are included, excluded, or required. */
      BurstablePerformance: v.optional(
        v.picklist(
          values[
            "LaunchTemplateData.InstanceRequirements.BurstablePerformance"
          ],
        ),
      ),
      /** Indicates whether instance types must support hibernation for On-Demand Instances. */
      RequireHibernateSupport: v.optional(v.boolean()),
      /** The minimum and maximum number of network interfaces. */
      NetworkInterfaceCount: v.optional(
        v.strictObject({
          /** The minimum number of network interfaces. */
          Min: v.optional(v.pipe(v.number(), v.integer())),
          /** The maximum number of network interfaces. */
          Max: v.optional(v.pipe(v.number(), v.integer())),
        }),
      ),
      /** Indicates whether instance types with instance store volumes are included, excluded, or required. */
      LocalStorage: v.optional(
        v.picklist(
          values["LaunchTemplateData.InstanceRequirements.LocalStorage"],
        ),
      ),
      /** The type of local storage that is required. */
      LocalStorageTypes: v.optional(
        v.array(
          v.picklist(
            values["LaunchTemplateData.InstanceRequirements.LocalStorageTypes"],
          ),
        ),
      ),
      /** The minimum and maximum amount of total local storage, in GB. */
      TotalLocalStorageGB: v.optional(
        v.strictObject({
          /** The minimum amount of total local storage, in GB. */
          Min: v.optional(v.number()),
          /** The maximum amount of total local storage, in GB. */
          Max: v.optional(v.number()),
        }),
      ),
      /** The minimum and maximum baseline bandwidth to Amazon EBS, in Mbps. */
      BaselineEbsBandwidthMbps: v.optional(
        v.strictObject({
          /** The minimum baseline bandwidth, in Mbps. */
          Min: v.optional(v.pipe(v.number(), v.integer())),
          /** The maximum baseline bandwidth, in Mbps. */
          Max: v.optional(v.pipe(v.number(), v.integer())),
        }),
      ),
      /** The accelerator types that must be on the instance type. */
      AcceleratorTypes: v.optional(
        v.array(
          v.picklist(
            values["LaunchTemplateData.InstanceRequirements.AcceleratorTypes"],
          ),
        ),
      ),
      /** The minimum and maximum number of accelerators (GPUs, FPGAs, or Amazon Web Services Inferentia chips) on an instance. */
      AcceleratorCount: v.optional(
        v.strictObject({
          /** The minimum number of accelerators. */
          Min: v.optional(v.pipe(v.number(), v.integer())),
          /** The maximum number of accelerators. */
          Max: v.optional(v.pipe(v.number(), v.integer())),
        }),
      ),
      /** Indicates whether instance types must have accelerators by specific manufacturers. */
      AcceleratorManufacturers: v.optional(
        v.array(
          v.picklist(
            values[
              "LaunchTemplateData.InstanceRequirements.AcceleratorManufacturers"
            ],
          ),
        ),
      ),
      /** The accelerators that must be on the instance type. */
      AcceleratorNames: v.optional(
        v.array(
          v.picklist(
            values["LaunchTemplateData.InstanceRequirements.AcceleratorNames"],
          ),
        ),
      ),
      /** The minimum and maximum amount of total accelerator memory, in MiB. */
      AcceleratorTotalMemoryMiB: v.optional(
        v.strictObject({
          /** The minimum amount of accelerator memory, in MiB. */
          Min: v.optional(v.pipe(v.number(), v.integer())),
          /** The maximum amount of accelerator memory, in MiB. */
          Max: v.optional(v.pipe(v.number(), v.integer())),
        }),
      ),
      /** The minimum and maximum amount of baseline network bandwidth, in gigabits per second (Gbps). */
      NetworkBandwidthGbps: v.optional(
        v.strictObject({
          /** The minimum amount of network bandwidth, in Gbps. */
          Min: v.optional(v.number()),
          /** The maximum amount of network bandwidth, in Gbps. */
          Max: v.optional(v.number()),
        }),
      ),
      /**
       * The instance types to apply your specified attributes against.
       *
       * Constraint: 0 to 400 entries, each entry 1 to 30 characters, each entry matching ^[a-zA-Z0-9\.\*\-]+$
       */
      AllowedInstanceTypes: v.optional(v.array(v.string())),
      /** [Price protection] The price protection threshold for Spot Instances, as a percentage of an identified On-Demand price. */
      MaxSpotPriceAsPercentageOfOptimalOnDemandPrice: v.optional(
        v.pipe(v.number(), v.integer()),
      ),
      /** The baseline performance to consider, using an instance family as a baseline reference. */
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
      /** Specifies whether instance types must support encrypting in-transit traffic between instances. */
      RequireEncryptionInTransit: v.optional(v.boolean()),
    }),
  ),
  /** The options for the instance hostname. */
  PrivateDnsNameOptions: v.optional(
    v.strictObject({
      /** The type of hostname for Amazon EC2 instances. */
      HostnameType: v.optional(
        v.picklist(
          values["LaunchTemplateData.PrivateDnsNameOptions.HostnameType"],
        ),
      ),
      /** Indicates whether to respond to DNS queries for instance hostnames with DNS A records. */
      EnableResourceNameDnsARecord: v.optional(v.boolean()),
      /** Indicates whether to respond to DNS queries for instance hostnames with DNS AAAA records. */
      EnableResourceNameDnsAAAARecord: v.optional(v.boolean()),
    }),
  ),
  /** The maintenance options for the instance. */
  MaintenanceOptions: v.optional(
    v.strictObject({
      /** Disables the automatic recovery behavior of your instance or sets it to default. */
      AutoRecovery: v.optional(
        v.picklist(
          values["LaunchTemplateData.MaintenanceOptions.AutoRecovery"],
        ),
      ),
    }),
  ),
  /** Indicates whether to enable the instance for stop protection. */
  DisableApiStop: v.optional(v.boolean()),
  /** Contains launch template settings to boost network performance for the type of workload that runs on your instance. */
  NetworkPerformanceOptions: v.optional(
    v.strictObject({
      /** Specify the bandwidth weighting option to boost the associated type of baseline bandwidth, as follows: */
      BandwidthWeighting: v.optional(
        v.picklist(
          values[
            "LaunchTemplateData.NetworkPerformanceOptions.BandwidthWeighting"
          ],
        ),
      ),
    }),
  ),
  /** The secondary interfaces to associate with instances launched from the template. */
  SecondaryInterfaces: v.optional(
    v.array(
      v.strictObject({
        /** Indicates whether the secondary interface is deleted when the instance is terminated. */
        DeleteOnTermination: v.optional(v.boolean()),
        /** The device index for the secondary interface attachment. */
        DeviceIndex: v.optional(v.pipe(v.number(), v.integer())),
        /** The private IPv4 addresses to assign to the secondary interface. */
        PrivateIpAddresses: v.optional(
          v.array(
            v.strictObject({
              /** The private IPv4 address. */
              PrivateIpAddress: v.optional(v.string()),
            }),
          ),
        ),
        /** The number of private IPv4 addresses to assign to the secondary interface. */
        PrivateIpAddressCount: v.optional(v.pipe(v.number(), v.integer())),
        /** The ID of the secondary subnet. */
        SecondarySubnetId: v.optional(v.string()),
        /** The type of secondary interface. */
        InterfaceType: v.optional(
          v.picklist(
            values["LaunchTemplateData.SecondaryInterfaces[].InterfaceType"],
          ),
        ),
        /** The index of the network card. */
        NetworkCardIndex: v.optional(v.pipe(v.number(), v.integer())),
        /** The IPv6 addresses to assign to the secondary interface. */
        Ipv6Addresses: v.optional(
          v.array(
            v.strictObject({
              /** The IPv6 address. */
              Ipv6Address: v.optional(v.string()),
            }),
          ),
        ),
        /** The number of IPv6 addresses to assign to the secondary interface. */
        Ipv6AddressCount: v.optional(v.pipe(v.number(), v.integer())),
        /** The number of ENA queues to create for the secondary interface. */
        EnaQueueCount: v.optional(v.pipe(v.number(), v.integer())),
        /** The VLAN mode of the secondary interface. */
        VlanMode: v.optional(
          v.picklist(
            values["LaunchTemplateData.SecondaryInterfaces[].VlanMode"],
          ),
        ),
      }),
    ),
  ),
});

export type LaunchTemplateData = v.InferOutput<typeof launchTemplateData>;
