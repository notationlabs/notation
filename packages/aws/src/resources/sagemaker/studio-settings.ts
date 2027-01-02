import * as v from "valibot";
import { optionalPackage } from "src/resources/utils/optional-package";
import { plainUrl, text, whole } from "./shared";

// The settings that Studio domains and spaces share. SageMaker checks the
// forms of ARNs, paths and names.

const values = (
  await optionalPackage(
    "sagemaker",
    () => import("@notation/blueprints-aws-sagemaker/domain"),
  )
).values;

const maybe = <const S extends v.GenericSchema>(schema: S) =>
  v.optional(schema);
const texts = v.array(text);
const status = v.picklist(["ENABLED", "DISABLED"]);
const switchable = v.strictObject({ Status: maybe(status) });
const minutes = whole(60, 525_600);
const gigabytes = whole(5, 16_384);

export const resourceSpec = v.strictObject({
  SageMakerImageArn: maybe(text),
  SageMakerImageVersionArn: maybe(text),
  SageMakerImageVersionAlias: maybe(text),
  InstanceType: maybe(
    v.picklist(
      values[
        "DefaultUserSettings.JupyterServerAppSettings.DefaultResourceSpec.InstanceType"
      ],
    ),
  ),
  LifecycleConfigArn: maybe(text),
  TrainingPlanArn: maybe(text),
});

const customImages = v.array(
  v.strictObject({
    ImageName: text,
    ImageVersionNumber: maybe(whole(0)),
    AppImageConfigName: text,
  }),
);
const codeRepositories = v.pipe(
  v.array(v.strictObject({ RepositoryUrl: plainUrl })),
  v.maxLength(10),
);

const jupyterServer = v.strictObject({
  DefaultResourceSpec: maybe(resourceSpec),
  LifecycleConfigArns: maybe(texts),
  CodeRepositories: maybe(codeRepositories),
});
const kernelGateway = v.strictObject({
  DefaultResourceSpec: maybe(resourceSpec),
  CustomImages: maybe(customImages),
  LifecycleConfigArns: maybe(texts),
});

const appLifecycle = v.strictObject({
  IdleSettings: maybe(
    v.strictObject({
      LifecycleManagement: maybe(status),
      IdleTimeoutInMinutes: maybe(minutes),
      MinIdleTimeoutInMinutes: maybe(minutes),
      MaxIdleTimeoutInMinutes: maybe(minutes),
    }),
  ),
});
const codeEditor = v.strictObject({
  DefaultResourceSpec: maybe(resourceSpec),
  CustomImages: maybe(customImages),
  LifecycleConfigArns: maybe(texts),
  AppLifecycleManagement: maybe(appLifecycle),
  BuiltInLifecycleConfigArn: maybe(text),
});
const jupyterLab = v.strictObject({
  ...codeEditor.entries,
  CodeRepositories: maybe(codeRepositories),
  EmrSettings: maybe(
    v.strictObject({
      AssumableRoleArns: maybe(texts),
      ExecutionRoleArns: maybe(texts),
    }),
  ),
});

const canvas = v.strictObject({
  TimeSeriesForecastingSettings: maybe(
    v.strictObject({
      Status: maybe(status),
      AmazonForecastRoleArn: maybe(text),
    }),
  ),
  ModelRegisterSettings: maybe(
    v.strictObject({
      Status: maybe(status),
      CrossAccountModelRegisterRoleArn: maybe(text),
    }),
  ),
  WorkspaceSettings: maybe(
    v.strictObject({ S3ArtifactPath: maybe(text), S3KmsKeyId: maybe(text) }),
  ),
  IdentityProviderOAuthSettings: maybe(
    v.pipe(
      v.array(
        v.strictObject({
          DataSourceName: maybe(
            v.picklist(
              values[
                "DefaultUserSettings.CanvasAppSettings.IdentityProviderOAuthSettings[].DataSourceName"
              ],
            ),
          ),
          Status: maybe(status),
          SecretArn: maybe(text),
        }),
      ),
      v.maxLength(20),
    ),
  ),
  DirectDeploySettings: maybe(switchable),
  KendraSettings: maybe(switchable),
  GenerativeAiSettings: maybe(
    v.strictObject({ AmazonBedrockRoleArn: maybe(text) }),
  ),
  EmrServerlessSettings: maybe(
    v.strictObject({ ExecutionRoleArn: maybe(text), Status: maybe(status) }),
  ),
});

const fileSystem = v.strictObject({
  FileSystemId: text,
  FileSystemPath: maybe(text),
});
const fileSystemConfigs = v.pipe(
  v.array(
    v.union([
      v.strictObject({ EFSFileSystemConfig: fileSystem }),
      v.strictObject({ FSxLustreFileSystemConfig: fileSystem }),
      v.strictObject({
        S3FileSystemConfig: v.strictObject({
          MountPath: maybe(text),
          S3Uri: text,
        }),
      }),
    ]),
  ),
  v.maxLength(10),
);
const storage = v.strictObject({
  DefaultEbsStorageSettings: maybe(
    v.strictObject({
      DefaultEbsVolumeSizeInGb: gigabytes,
      MaximumEbsVolumeSizeInGb: gigabytes,
    }),
  ),
});
const posixUser = v.strictObject({
  Uid: whole(10_000, 4_000_000),
  Gid: whole(1_001, 4_000_000),
});

const hidden = <const Options extends readonly [string, ...string[]]>(
  options: Options,
) => maybe(v.array(v.picklist(options)));

export const defaultUserSettings = v.strictObject({
  ExecutionRole: maybe(text),
  SecurityGroups: maybe(texts),
  SharingSettings: maybe(
    v.strictObject({
      NotebookOutputOption: maybe(
        v.picklist(
          values["DefaultUserSettings.SharingSettings.NotebookOutputOption"],
        ),
      ),
      S3OutputPath: maybe(text),
      S3KmsKeyId: maybe(text),
    }),
  ),
  JupyterServerAppSettings: maybe(jupyterServer),
  KernelGatewayAppSettings: maybe(kernelGateway),
  TensorBoardAppSettings: maybe(
    v.strictObject({ DefaultResourceSpec: maybe(resourceSpec) }),
  ),
  RStudioServerProAppSettings: maybe(
    v.strictObject({
      AccessStatus: maybe(status),
      UserGroup: maybe(
        v.picklist(
          values["DefaultUserSettings.RStudioServerProAppSettings.UserGroup"],
        ),
      ),
    }),
  ),
  RSessionAppSettings: maybe(
    v.strictObject({
      DefaultResourceSpec: maybe(resourceSpec),
      CustomImages: maybe(customImages),
    }),
  ),
  CanvasAppSettings: maybe(canvas),
  CodeEditorAppSettings: maybe(codeEditor),
  JupyterLabAppSettings: maybe(jupyterLab),
  SpaceStorageSettings: maybe(storage),
  DefaultLandingUri: maybe(text),
  StudioWebPortal: maybe(status),
  CustomPosixUserConfig: maybe(posixUser),
  CustomFileSystemConfigs: maybe(fileSystemConfigs),
  StudioWebPortalSettings: maybe(
    v.strictObject({
      HiddenMlTools: hidden(
        values["DefaultUserSettings.StudioWebPortalSettings.HiddenMlTools"],
      ),
      HiddenAppTypes: hidden(
        values["DefaultUserSettings.StudioWebPortalSettings.HiddenAppTypes"],
      ),
      HiddenInstanceTypes: hidden(
        values[
          "DefaultUserSettings.StudioWebPortalSettings.HiddenInstanceTypes"
        ],
      ),
      HiddenSageMakerImageVersionAliases: maybe(
        v.array(
          v.strictObject({
            SageMakerImageName: maybe(
              v.picklist(
                values[
                  "DefaultUserSettings.StudioWebPortalSettings.HiddenSageMakerImageVersionAliases[].SageMakerImageName"
                ],
              ),
            ),
            VersionAliases: maybe(texts),
          }),
        ),
      ),
      ExecutionRoleSessionNameMode: maybe(
        v.picklist(
          values[
            "DefaultUserSettings.StudioWebPortalSettings.ExecutionRoleSessionNameMode"
          ],
        ),
      ),
      HiddenSpaceFeatures: hidden(
        values[
          "DefaultUserSettings.StudioWebPortalSettings.HiddenSpaceFeatures"
        ],
      ),
    }),
  ),
  AutoMountHomeEFS: maybe(
    v.picklist(values["DefaultUserSettings.AutoMountHomeEFS"]),
  ),
});

export const defaultSpaceSettings = v.strictObject({
  ExecutionRole: maybe(text),
  SecurityGroups: maybe(texts),
  JupyterServerAppSettings: maybe(jupyterServer),
  KernelGatewayAppSettings: maybe(kernelGateway),
  JupyterLabAppSettings: maybe(jupyterLab),
  SpaceStorageSettings: maybe(storage),
  CustomPosixUserConfig: maybe(posixUser),
  CustomFileSystemConfigs: maybe(fileSystemConfigs),
});

export const domainSettings = v.strictObject({
  SecurityGroupIds: maybe(texts),
  RStudioServerProDomainSettings: maybe(
    v.strictObject({
      DomainExecutionRoleArn: text,
      RStudioConnectUrl: maybe(plainUrl),
      RStudioPackageManagerUrl: maybe(plainUrl),
      DefaultResourceSpec: maybe(resourceSpec),
    }),
  ),
  ExecutionRoleIdentityConfig: maybe(
    v.picklist(values["DomainSettings.ExecutionRoleIdentityConfig"]),
  ),
  TrustedIdentityPropagationSettings: maybe(v.strictObject({ Status: status })),
  DockerSettings: maybe(
    v.strictObject({
      EnableDockerAccess: maybe(status),
      VpcOnlyTrustedAccounts: maybe(texts),
      RootlessDocker: maybe(status),
    }),
  ),
  AmazonQSettings: maybe(
    v.strictObject({ Status: maybe(status), QProfileArn: maybe(text) }),
  ),
  UnifiedStudioSettings: maybe(
    v.strictObject({
      StudioWebPortalAccess: maybe(status),
      DomainAccountId: maybe(text),
      DomainRegion: maybe(text),
      DomainId: maybe(text),
      ProjectId: maybe(text),
      EnvironmentId: maybe(text),
      ProjectS3Path: maybe(text),
      SingleSignOnApplicationArn: maybe(text),
    }),
  ),
  IpAddressType: maybe(v.picklist(values["DomainSettings.IpAddressType"])),
});

const spaceIdle = v.strictObject({
  IdleSettings: maybe(v.strictObject({ IdleTimeoutInMinutes: maybe(minutes) })),
});

/** The settings of a space, without the type of its app. */
export const spaceSettings = {
  JupyterServerAppSettings: maybe(jupyterServer),
  KernelGatewayAppSettings: maybe(kernelGateway),
  CodeEditorAppSettings: maybe(
    v.strictObject({
      DefaultResourceSpec: maybe(resourceSpec),
      AppLifecycleManagement: maybe(spaceIdle),
    }),
  ),
  JupyterLabAppSettings: maybe(
    v.strictObject({
      DefaultResourceSpec: maybe(resourceSpec),
      CodeRepositories: maybe(codeRepositories),
      AppLifecycleManagement: maybe(spaceIdle),
    }),
  ),
  SpaceStorageSettings: maybe(
    v.strictObject({
      EbsStorageSettings: maybe(
        v.strictObject({ EbsVolumeSizeInGb: gigabytes }),
      ),
    }),
  ),
  SpaceManagedResources: maybe(status),
  CustomFileSystems: maybe(
    v.pipe(
      v.array(
        v.union([
          v.strictObject({
            EFSFileSystem: v.strictObject({ FileSystemId: text }),
          }),
          v.strictObject({
            FSxLustreFileSystem: v.strictObject({ FileSystemId: text }),
          }),
          v.strictObject({ S3FileSystem: v.strictObject({ S3Uri: text }) }),
        ]),
      ),
      v.maxLength(5),
    ),
  ),
  RemoteAccess: maybe(status),
};
