// Checking level: untested
import { resource } from "@notation/resource";
import * as v from "valibot";
import { change } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { oneAtATime } from "src/resources/utils/one-at-a-time";
import { optionalPackage } from "src/resources/utils/optional-package";
import { inConfigForm } from "src/resources/utils/same-form";
import { ecrClient } from "./client";
import { registryIdOf, registrySettingTaken } from "./registry";

const values = (
  await optionalPackage(
    "ecr",
    () =>
      import("@notation/blueprints-aws-ecr/registry-scanning-configuration"),
  )
).values;

const rulesValue = v.pipe(
  v.array(
    v.strictObject({
      /** When ECR scans the images. */
      scanFrequency: v.picklist(values["rules[].scanFrequency"]),
      /** The repositories that the rule applies to. */
      repositoryFilters: v.pipe(
        v.array(
          v.strictObject({
            /** The name of a repository, in which `*` stands for any text. */
            filter: v.string(),
            filterType: v.picklist(
              values["rules[].repositoryFilters[].filterType"],
            ),
          }),
        ),
        v.minLength(1),
        v.maxLength(100),
      ),
    }),
  ),
  v.maxLength(2),
);

type Settings = {
  ScanType: (typeof values)["scanType"][number];
  Rules: v.InferOutput<typeof rulesValue>;
};

export type ECRRegistryScanningConfigurationSchema = {
  Key: { RegistryId: string };
  CreateParams: Settings;
  UpdateParams: Settings;
  ReadResult: {};
};

const ecrRegistryScanningConfiguration =
  resource<ECRRegistryScanningConfigurationSchema>({
    type: "aws/ecr/ECRRegistryScanningConfiguration",
    provider: "@notation/aws/resources/ecr",
    deletes: false,
    untested: true,
  });

const createInTurn = oneAtATime();

/** What a registry has if nobody has set its scanning. */
const DEFAULT: Settings = { ScanType: "BASIC", Rules: [] };

/**
 * Untested. Replacement is disabled. How ECR scans the images of the private
 * registry of an account in a Region for vulnerabilities. A registry always has
 * this setting. Create fails unless it is the default, which is basic scanning
 * without rules. Delete sets the default again. If someone else changes the
 * setting between the read and the create, deploy overwrites it.
 *
 * Follows the blueprint `aws/ecr/registry-scanning-configuration` at version 2.0.0.
 */
export const ECRRegistryScanningConfiguration = ecrRegistryScanningConfiguration
  .defineSchema({
    /** The ID of the registry, which is the ID of the account. */
    RegistryId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** `BASIC`, or `ENHANCED` for scans by Amazon Inspector, which cost money. */
    ScanType: {
      propertyType: "param",
      presence: "required",
      value: v.picklist(values.scanType),
    },
    /**
     * Which repositories ECR scans, and when. ECR doesn't scan the others by
     * itself.
     *
     * Constraint: 0 to 2 entries, and at least 1 with `ENHANCED`
     */
    Rules: {
      propertyType: "param",
      presence: "required",
      value: rulesValue,
    },
  } as const)
  .defineOperations({
    create: (params) =>
      createInTurn(async () => {
        const { RegistryId, ...live } = await readScanning();
        if (!isDefault(live)) {
          throw registrySettingTaken(
            "a scanning configuration",
            'set the registry to "BASIC" scanning without rules in ECR',
          );
        }
        try {
          await putScanning(params);
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
        return { RegistryId };
      }),

    read: async (key, _context, params) => {
      const live = await readScanning();
      return {
        ...key,
        ScanType: live.ScanType,
        Rules: inConfigForm(params?.Rules, live.Rules) ?? live.Rules,
      };
    },

    update: async (_key, _patch, params) => {
      await change(() => putScanning(params));
    },

    delete: async () => {
      if (isDefault(await readScanning())) return;
      await change(() => putScanning(DEFAULT));
    },

    deriveParams: ({ config }) => {
      if (
        config.ScanType === "ENHANCED" &&
        Array.isArray(config.Rules) &&
        config.Rules.length === 0
      ) {
        throw new Error(
          'ECRRegistryScanningConfiguration needs a rule for "ENHANCED" scanning. Without one, ECR scans all repositories continuously. To do that, set a rule with the scanFrequency "CONTINUOUS_SCAN" and the filter "*".',
        );
      }
      return {};
    },
  });

export type ECRRegistryScanningConfigurationInstance = InstanceType<
  typeof ECRRegistryScanningConfiguration
>;

const isDefault = ({ ScanType, Rules }: Settings) =>
  ScanType === DEFAULT.ScanType && Rules.length === 0;

async function readScanning(): Promise<Settings & { RegistryId: string }> {
  const output = await change(() =>
    ecrClient().getRegistryScanningConfiguration({}),
  );
  const live = output.scanningConfiguration;
  // Without this, an answer that lacks the setting would count as the default.
  if (!live) throw new Error("ECR returned no scanning configuration");
  return {
    RegistryId: registryIdOf(output),
    ScanType: live.scanType ?? DEFAULT.ScanType,
    Rules: (live.rules ?? []) as Settings["Rules"],
  };
}

const putScanning = ({ ScanType, Rules }: Settings) =>
  ecrClient().putRegistryScanningConfiguration({
    scanType: ScanType,
    rules: Rules,
  });
