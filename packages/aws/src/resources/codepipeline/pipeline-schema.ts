import * as v from "valibot";
import { optionalPackage } from "src/resources/utils/optional-package";

const values = (
  await optionalPackage(
    "codepipeline",
    () => import("@notation/blueprints-aws-codepipeline/pipeline"),
  )
).values;

export const executionModes = values.executionMode;
export const pipelineTypes = values.pipelineType;

export const text = (max: number, min = 1) =>
  v.pipe(v.string(), v.minLength(min), v.maxLength(max));

/** The name of a pipeline, a stage, an action or a rule. */
export const nameValue = v.pipe(
  v.string(),
  v.regex(
    /^[A-Za-z0-9.@\-_]{1,100}$/,
    "Expected 1 to 100 letters, digits and the characters . @ - _",
  ),
);

export const roleArn = v.pipe(
  v.string(),
  v.maxLength(1024),
  v.regex(
    /^arn:aws(-[\w]+)*:iam::[0-9]{12}:role\//,
    "Expected the ARN of a role",
  ),
);

export const artifactStore = v.strictObject({
  type: v.picklist(values["artifactStore.type"]),
  location: v.pipe(
    v.string(),
    v.regex(/^[a-zA-Z0-9\-.]{3,63}$/, "Expected the name of a bucket"),
  ),
  encryptionKey: v.optional(
    v.strictObject({
      id: text(400),
      type: v.picklist(values["artifactStore.encryptionKey.type"]),
    }),
  ),
});

/**
 * The settings of actions and rules that name or choose something. AWS's action
 * and rule references have some others, which can hold a secret: `OAuthToken`,
 * `EnvironmentVariables`, `ParameterOverrides`, `Parameters`, `UserParameters`,
 * `Variables`, `BuildspecOverride`, and all settings of custom actions.
 */
const PLAIN_SETTINGS = new Set(
  `ActionMode AdministrationRoleArn AlarmName AlarmStates Alarms
  AllowOverrideForS3ObjectKey App AppSpecTemplateArtifact AppSpecTemplatePath
  AppType Application ApplicationName BatchEnabled BranchName BucketName
  CacheControl CallAs CannedACL Capabilities ChangeSetName ClusterName
  CombineArtifacts ComputeType ConcurrencyMode ConfigurationFilePath
  ConfigurationProfile ConnectionArn CriticalThreshold Cron CustomData
  DeploySpec DeployStrategy DeploymentGroupName DeploymentStrategy
  DeploymentTargets DeploymentTimeout DetectChanges DevicePoolArn
  DockerFilePath ECRRepositoryName Environment EnvironmentName EnvironmentType
  ExecutionNamePrefix ExecutionRoleName Extract FailureToleranceCount
  FailureTolerancePercentage FileName FullRepositoryId FunctionAlias
  FunctionName HelmChartLocation HelmReleaseName HelmValuesFiles HighThreshold
  Image1ArtifactName Image1ContainerName Image2ArtifactName Image2ContainerName
  Image3ArtifactName Image3ContainerName Image4ArtifactName Image4ContainerName
  ImageTag ImageTags Input InputArtifactConfigurationPath InputType
  InspectorRunMode InstanceTagKey InstanceTagValue InstanceType
  KMSEncryptionKeyARN LowThreshold ManifestFiles MaxBatch MaxConcurrentCount
  MaxConcurrentPercentage MaxError MediumThreshold Namespace NotificationArn
  ObjectKey Operator OrganizationsAutoDeployment OutputArtifactFormat
  OutputFileName PermissionModel PipelineName PollForSourceChanges PostScript
  PreScript PrimarySource ProductId ProductType ProductVersionDescription
  ProductVersionName ProjectId ProjectName PublishedTargetVersion Regions
  RegionConcurrencyType RegistryType RepositoryName RoleArn S3Bucket
  S3ObjectKey SecurityGroupIds ServiceName ServiceRoleArnOverride
  SourceRevisions StackName StackSetName StateMachineArn Subnets
  TargetDirectory TargetGroupNameList TaskDefinitionTemplateArtifact
  TaskDefinitionTemplatePath TemplateConfiguration TemplateFilePath
  TemplatePath Test TestSpec TestType TimeZone Value Variable VpcId
  WaitTime`.split(/\s+/),
);

/** `Input` of Step Functions is a path or the input itself. */
export const isPlainSetting = (
  name: string,
  configuration: Record<string, unknown>,
) =>
  PLAIN_SETTINGS.has(name) &&
  (name !== "Input" || configuration.InputType === "FilePath");

const configuration = v.pipe(
  v.record(v.string(), text(1000, 0)),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const settings = dataset.value;
    const unsafe = Object.keys(settings).filter(
      (name) => !isPlainSetting(name, settings),
    );
    if (unsafe.length > 0) {
      addIssue({
        message: `${unsafe.join(", ")} can hold a secret, which the state would store as plain text, so the setting isn't supported`,
      });
    }
  }),
);

const commands = v.pipe(v.array(text(1000)), v.minLength(1), v.maxLength(50));

const artifactName = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9_-]{1,100}$/,
    "Expected 1 to 100 letters, digits, hyphens and underscores",
  ),
);
const inputArtifacts = v.array(v.strictObject({ name: artifactName }));
const region = text(30, 4);
const timeoutInMinutes = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(5),
  v.maxValue(86400),
);

const actionTypeId = v.strictObject({
  category: v.picklist(values["stages[].actions[].actionTypeId.category"]),
  owner: v.picklist(values["stages[].actions[].actionTypeId.owner"]),
  provider: text(35),
  version: text(9),
});

const action = v.strictObject({
  name: nameValue,
  actionTypeId,
  runOrder: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(999)),
  ),
  configuration: v.optional(configuration),
  commands: v.optional(commands),
  inputArtifacts: v.optional(inputArtifacts),
  outputArtifacts: v.optional(
    v.array(
      v.strictObject({
        name: artifactName,
        files: v.optional(
          v.pipe(v.array(text(128)), v.minLength(1), v.maxLength(10)),
        ),
      }),
    ),
  ),
  outputVariables: v.optional(
    v.pipe(v.array(text(128)), v.minLength(1), v.maxLength(15)),
  ),
  roleArn: v.optional(roleArn),
  region: v.optional(region),
  namespace: v.optional(text(100)),
  timeoutInMinutes: v.optional(timeoutInMinutes),
  environmentVariables: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          name: v.pipe(
            v.string(),
            v.regex(
              /^[A-Za-z0-9_]{1,128}$/,
              "Expected 1 to 128 letters, digits and underscores",
            ),
          ),
          type: v.picklist(
            ["SECRETS_MANAGER"],
            "Expected SECRETS_MANAGER. A PLAINTEXT variable isn't supported, because the state would store a secret in it as plain text.",
          ),
          value: text(2000),
        }),
      ),
      v.minLength(1),
      v.maxLength(10),
    ),
  ),
});

const result = v.picklist(values["stages[].onFailure.result"]);

const conditions = v.pipe(
  v.array(
    v.strictObject({
      result: v.optional(result),
      rules: v.optional(
        v.pipe(
          v.array(
            v.strictObject({
              name: nameValue,
              ruleTypeId: v.strictObject({
                category: v.literal("Rule"),
                owner: v.optional(v.literal("AWS")),
                provider: text(35),
                version: v.optional(text(9)),
              }),
              configuration: v.optional(configuration),
              commands: v.optional(commands),
              inputArtifacts: v.optional(inputArtifacts),
              roleArn: v.optional(roleArn),
              region: v.optional(region),
              timeoutInMinutes: v.optional(timeoutInMinutes),
            }),
          ),
          v.minLength(1),
          v.maxLength(5),
        ),
      ),
    }),
  ),
  v.length(1, "Expected one condition"),
);

export const stages = v.pipe(
  v.array(
    v.strictObject({
      name: nameValue,
      actions: v.pipe(v.array(action), v.minLength(1), v.maxLength(50)),
      onFailure: v.optional(
        v.strictObject({
          result: v.optional(result),
          retryConfiguration: v.optional(
            v.strictObject({
              retryMode: v.optional(
                v.picklist(
                  values["stages[].onFailure.retryConfiguration.retryMode"],
                ),
              ),
            }),
          ),
          conditions: v.optional(conditions),
        }),
      ),
      onSuccess: v.optional(v.strictObject({ conditions })),
      beforeEntry: v.optional(v.strictObject({ conditions })),
    }),
  ),
  v.minLength(2, "Expected at least 2 stages"),
  v.maxLength(50),
);

/** A default value can hold a secret, so a variable has none. */
export const variables = v.pipe(
  v.array(
    v.strictObject({
      name: v.pipe(
        v.string(),
        v.regex(
          /^[A-Za-z0-9@\-_]{1,128}$/,
          "Expected 1 to 128 letters, digits and the characters @ - _",
        ),
      ),
      description: v.optional(text(200, 0)),
      defaultValue: v.optional(
        v.never(
          "Not supported, because the state would store a secret in it as plain text. Pass the value when you start the pipeline.",
        ),
      ),
    }),
  ),
  v.maxLength(50),
);

const patterns = v.optional(
  v.pipe(v.array(text(255)), v.minLength(1), v.maxLength(8)),
);
const filter = v.optional(
  v.strictObject({ includes: patterns, excludes: patterns }),
);

export const triggers = v.pipe(
  v.array(
    v.strictObject({
      providerType: v.picklist(values["triggers[].providerType"]),
      gitConfiguration: v.strictObject({
        sourceActionName: nameValue,
        push: v.optional(
          v.pipe(
            v.array(
              v.strictObject({
                tags: filter,
                branches: filter,
                filePaths: filter,
              }),
            ),
            v.minLength(1),
            v.maxLength(3),
          ),
        ),
        pullRequest: v.optional(
          v.pipe(
            v.array(
              v.strictObject({
                events: v.optional(
                  v.array(
                    v.picklist(
                      values[
                        "triggers[].gitConfiguration.pullRequest[].events"
                      ],
                    ),
                  ),
                ),
                branches: filter,
                filePaths: filter,
              }),
            ),
            v.minLength(1),
            v.maxLength(3),
          ),
        ),
      }),
    }),
  ),
  v.maxLength(50),
);
