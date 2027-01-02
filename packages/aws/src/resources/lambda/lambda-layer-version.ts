// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type OutputRef,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { values } from "@notation/blueprints-aws-lambda/layer-version";
import type { BundleLike } from "@notation/build/resources";
import type { fs } from "@notation/std/resources";
import { lambdaClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { readCode } from "./read-code";

const s3Content = v.strictObject({
  S3Bucket: v.string(),
  S3Key: v.string(),
  /** Needed to publish again when the object changes. */
  S3ObjectVersion: v.optional(v.string()),
  /**
   * `COPY`, the default, keeps a copy in Lambda. `REFERENCE` reads the object
   * from the bucket, whose policy must allow it.
   */
  S3ObjectStorageMode: v.optional(
    v.picklist(values["Content.S3ObjectStorageMode"]),
  ),
});

export type LambdaLayerVersionKey = { LayerName: string; Version: number };

export type LambdaLayerVersionCreateParams = {
  LayerName: string;
  Content?: v.InferOutput<typeof s3Content>;
  /** The zip archive to upload, relative to the project root. */
  CodeFilePath?: string;
  CodeSha256?: string;
  Description?: string;
  CompatibleRuntimes?: (typeof values)["CompatibleRuntimes"][number][];
  CompatibleArchitectures?: (typeof values)["CompatibleArchitectures"][number][];
  LicenseInfo?: string;
};

export type LambdaLayerVersionSchema = {
  Key: LambdaLayerVersionKey;
  CreateParams: LambdaLayerVersionCreateParams;
  UpdateParams: {};
  ReadResult: { LayerArn: string; LayerVersionArn: string };
};

export type LambdaLayerVersionDependencies = {
  /** The zip archive of the layer. Without it, config needs `Content`. */
  zipFile?: fs.ZipFileInstance | fs.FileInstance | BundleLike;
};

const lambdaLayerVersion = resource<LambdaLayerVersionSchema>({
  type: "aws/lambda/LambdaLayerVersion",
  provider: "@notation/aws/resources",
  deletes: false,
  // Each create gets a new number, so functions can move to the new version
  // before deploy deletes the old one.
  replaceCreatesFirst: true,
});

const lambdaLayerVersionSchema = lambdaLayerVersion.defineSchema({
  /** The name of the layer. Several versions can share it. */
  LayerName: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9-_]{1,140}$/,
        "Expected a name of 1 to 140 letters, digits, - and _, not an ARN",
      ),
    ),
  },
  /** The number that Lambda gives the version, which it never uses again. */
  Version: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.number(),
  },
  /** An archive in S3, in place of the dependency `zipFile`. */
  Content: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: s3Content,
  },
  CodeFilePath: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    hidden: true,
    value: v.string(),
  },
  CodeSha256: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.maxLength(256)),
  },
  /** Labels to filter lists by. A function with another runtime can use it. */
  CompatibleRuntimes: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.array(v.picklist(values.CompatibleRuntimes)),
      v.maxLength(15),
    ),
  },
  /** Labels to filter lists by, as `CompatibleRuntimes` are. */
  CompatibleArchitectures: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.array(v.picklist(values.CompatibleArchitectures)),
      v.maxLength(2),
    ),
  },
  /** An SPDX identifier, a URL or the text of the license. */
  LicenseInfo: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.maxLength(512)),
  },
  /** The ARN of the layer, without the version. */
  LayerArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The ARN to add to the `Layers` of a function. */
  LayerVersionArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * A version of a Lambda layer, whose archive comes from the dependency
 * `zipFile` or from S3. Lambda can't change a version, so any change publishes
 * a new one, moves the functions that use its output `LayerVersionArn`, and
 * then deletes the old one. Delete succeeds when the version is already gone.
 *
 * Follows the blueprint `aws/lambda/layer-version` at version 1.0.0.
 */
export const LambdaLayerVersion = lambdaLayerVersionSchema
  .defineOperations({
    // Every call makes a new version, also with the same content.
    create: async ({ CodeFilePath, CodeSha256, Content, ...params }) => {
      const content =
        CodeFilePath && CodeSha256
          ? { ZipFile: await readCode(CodeFilePath, CodeSha256) }
          : Content;
      if (!content) throw new Error(ONE_ARCHIVE);
      const lambda = lambdaClient();
      let output;
      try {
        output = await lambda.publishLayerVersion({
          ...params,
          Content: content,
        });
      } catch (error) {
        const known = matchError(error, lambda.publishLayerVersion);
        throw mapToStandardCreateError(error, { known });
      }
      if (!output.Version) {
        throw new Error(
          `Lambda didn't return the number of the new version of the layer ${params.LayerName}. Check its versions before you deploy again.`,
        );
      }
      return { Version: output.Version };
    },

    // The params are left out, because a difference in them would replace the
    // version, and Lambda can't change them. The download link in the answer
    // carries temporary credentials, so it is left out too.
    read: async ({ LayerName, Version }) => {
      const lambda = lambdaClient();
      try {
        const { LayerArn, LayerVersionArn } = await lambda.getLayerVersion({
          LayerName,
          VersionNumber: Version,
        });
        return { LayerName, Version, LayerArn, LayerVersionArn };
      } catch (error) {
        const known = matchError(error, lambda.getLayerVersion);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError("LambdaLayerVersion was not found", {
            cause: error,
          });
        }
        throw mapToStandardError(error, { known });
      }
    },

    delete: async ({ LayerName, Version }) => {
      const lambda = lambdaClient();
      try {
        await lambda.deleteLayerVersion({ LayerName, VersionNumber: Version });
      } catch (error) {
        const known = matchError(error, lambda.deleteLayerVersion);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<LambdaLayerVersionDependencies>()
  .deriveParams(({ config, deps }) => {
    const archive = deps.zipFile as Pick<BundleLike, "outputRef"> | undefined;
    if (Boolean(archive) === Boolean(config.Content)) {
      throw new Error(ONE_ARCHIVE);
    }
    return {
      CodeFilePath: archive?.outputRef("filePath") as
        OutputRef<string> | undefined,
      CodeSha256: archive?.outputRef("fileSha256") as
        OutputRef<string> | undefined,
    };
  });

export type LambdaLayerVersionInstance = InstanceType<
  typeof LambdaLayerVersion
>;

const ONE_ARCHIVE =
  "A LambdaLayerVersion needs one archive: the dependency zipFile, or Content with an S3 object.";
