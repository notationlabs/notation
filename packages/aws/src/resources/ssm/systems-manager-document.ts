// Checking level: untested
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as v from "valibot";
import { fromProjectRoot } from "@notation/core/paths";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { errorMetadata } from "@notation/blueprints-core";
import { sortedJson } from "@notation/utils";
import type { DescribeDocumentOutput } from "@notation/blueprints-aws-ssm";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { findAssociationId } from "./associations";
import { systemsManagerClient } from "./client";
import { knownError } from "./errors";
import { readTags, writeTags } from "./tags";

const values = (
  await optionalPackage(
    "ssm",
    () => import("@notation/blueprints-aws-ssm/document"),
  )
).values;

// AWS deletes an ApplicationConfigurationSchema only with Force, and doesn't
// say what that does to the documents that use the schema.
type DocumentType = Exclude<
  (typeof values.DocumentType)[number],
  "ApplicationConfigurationSchema"
>;
const DOCUMENT_TYPES = values.DocumentType.filter(
  (type): type is DocumentType => type !== "ApplicationConfigurationSchema",
);

const versionName = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9_.-]{1,128}$/,
    "Expected 1 to 128 letters, digits and _ - .",
  ),
);
const requires = v.pipe(
  v.array(
    v.strictObject({
      Name: v.pipe(v.string(), v.regex(/^[a-zA-Z0-9_\-.:/]{3,128}$/)),
      Version: v.optional(
        v.pipe(v.string(), v.regex(/^(\$LATEST|\$DEFAULT|[1-9][0-9]*)$/)),
      ),
      RequireType: v.optional(v.pipe(v.string(), v.maxLength(128))),
      VersionName: v.optional(versionName),
    }),
  ),
  v.minLength(1),
);
const attachments = v.pipe(
  v.array(
    v.strictObject({
      Key: v.picklist(values["Attachments[].Key"]),
      Values: v.pipe(
        v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(1_024))),
        v.length(1),
      ),
      Name: v.optional(v.pipe(v.string(), v.regex(/^[a-zA-Z0-9_\-.]{3,128}$/))),
    }),
  ),
  v.minLength(1),
  v.maxLength(20),
);

export type SystemsManagerDocumentKey = { Name: string };

export type SystemsManagerDocumentUpdateParams = {
  ContentFile: string;
  ContentSha256: string;
  DocumentFormat?: (typeof values.DocumentFormat)[number];
  DisplayName?: string;
  VersionName?: string;
  TargetType?: string;
  CloudProviders?: (typeof values.CloudProviders)[number][];
  Attachments?: v.InferOutput<typeof attachments>;
  Tags?: Tags;
};

export type SystemsManagerDocumentCreateParams = SystemsManagerDocumentKey &
  SystemsManagerDocumentUpdateParams & {
    DocumentType: DocumentType;
    Requires?: v.InferOutput<typeof requires>;
  };

export type SystemsManagerDocumentSchema = {
  Key: SystemsManagerDocumentKey;
  CreateParams: SystemsManagerDocumentCreateParams;
  UpdateParams: SystemsManagerDocumentUpdateParams;
  ReadResult: { DefaultVersion: string; LatestVersion: string };
};

const systemsManagerDocument = resource<SystemsManagerDocumentSchema>({
  type: "aws/ssm/SystemsManagerDocument",
  provider: "@notation/aws/resources/ssm",
  deletes: "versions of the document",
  untested: true,
  requireCreateResult: true,
});

const fixedParam = (name: string) => () =>
  `AWS can't change ${name} of a document, and a new document would lose every version of this one. Set ${name} back, or declare another document with its own ID and name.`;

const systemsManagerDocumentSchema = systemsManagerDocument.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(?!aws|amazon|amzn|AWSEC2|AWSConfigRemediation|AWSSupport)[a-zA-Z0-9_.-]{3,128}$/,
        "Expected 3 to 128 letters, digits and _ - . without a prefix that AWS reserves, such as aws or amazon",
      ),
    ),
    rejectReplace: fixedParam("Name"),
  },
  /**
   * The file with the whole document, relative to the project root. It is a
   * path, because state keeps all of config and a document can hold a secret.
   */
  ContentFile: {
    propertyType: "param",
    presence: "required",
    hidden: true,
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /** Stands for the text of the document in state, plans and comparisons. */
  ContentSha256: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  DocumentType: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(DOCUMENT_TYPES),
    rejectReplace: fixedParam("DocumentType"),
  },
  DocumentFormat: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.DocumentFormat),
    default: "JSON",
  },
  DisplayName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w.\-:/ ]{1,1024}$/,
        "Expected up to 1,024 letters, digits, spaces and _ . - : /",
      ),
    ),
  },
  /** A name for this version. Each version needs another one. */
  VersionName: {
    propertyType: "param",
    presence: "optional",
    value: versionName,
  },
  /** What the document can run on, such as `/AWS::EC2::Instance`, or `/` for all. */
  TargetType: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.maxLength(200),
      v.regex(/^\/[\w.\-:/]*$/, "Expected a type that starts with a slash"),
    ),
  },
  CloudProviders: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(v.picklist(values.CloudProviders)),
      v.minLength(1),
      v.maxLength(10),
    ),
  },
  /** The documents that this one needs. Only a new document can have them. */
  Requires: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: requires,
    rejectReplace: fixedParam("Requires"),
  },
  /** Where AWS finds the files of the document. Deploy can't read them back. */
  Attachments: {
    propertyType: "param",
    presence: "optional",
    value: attachments,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  /** The version that runs by default, which has the settings of config. */
  DefaultVersion: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  LatestVersion: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

/** The settings of a version that deploy reads, apart from its content. */
const OBSERVED = [
  "DisplayName",
  "VersionName",
  "TargetType",
  "CloudProviders",
] as const;

/** The settings that AWS might keep when a new version leaves them out. */
const NOT_REMOVABLE = [
  "DisplayName",
  "TargetType",
  "CloudProviders",
  "Attachments",
] as const;

/**
 * Untested. Replacement is disabled. A Systems Manager document, such as a
 * command or an Automation runbook. A change makes a new version and then the
 * default one. Create fails when a document has the name, and deploy doesn't
 * take it over. Delete deletes every version.
 *
 * Follows the blueprints `aws/ssm/document` at version 1.0.0 and
 * `aws/ssm/tags` at version 1.0.0.
 */
export const SystemsManagerDocument =
  systemsManagerDocumentSchema.defineOperations({
    create: async (params) => {
      const { Name } = params;
      const Content = await readContent(params);
      if (await findVersion(Name, DEFAULT)) throw new Error(takenMessage(Name));
      try {
        await systemsManagerClient().createDocument({
          Name,
          Content,
          DocumentFormat: formatOf(params),
          DocumentType: params.DocumentType,
          DisplayName: params.DisplayName,
          VersionName: params.VersionName,
          TargetType: params.TargetType,
          CloudProviders: params.CloudProviders,
          Requires: params.Requires,
          Attachments: params.Attachments,
          Tags: tagList(params.Tags, "Key", "Value"),
        });
      } catch (error) {
        const known = knownError(error);
        // The name was free a moment ago. The SDK sends the request again when
        // an answer is lost, so this deploy may have made the document.
        if (known?.kind === "already exists") {
          throw new ResourceCreationUnknownError(takenMessage(Name), {
            cause: error,
          });
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    // Reads the default version, because that one runs. DocumentType and
    // Requires are left out, because AWS can't change them. Attachments are
    // left out, because AWS returns only their names.
    read: async ({ Name }, context, params) => {
      const live = await findVersion(Name, DEFAULT);
      if (!live) {
        throw new ResourceNotFoundError("SystemsManagerDocument was not found");
      }
      checkActive(live, context);
      return {
        Name,
        ...(await versionSettings(live, params)),
        DefaultVersion: live.DocumentVersion,
        LatestVersion: live.LatestVersion,
        Tags: await readTags("Document", Name),
      };
    },

    update: async ({ Name }, patch, params, _state, context) =>
      keepContext(context, async () => {
        if (Object.keys(patch).some((name) => name !== "Tags")) {
          const version = await wantedVersion(Name, patch, params, context);
          const progress = { ...context, version };
          const live = await findVersion(Name, { DocumentVersion: version });
          if (!live) {
            throw waiting(`version ${version} of the document ${Name}`, {
              ...progress,
            });
          }
          checkActive(live, progress);
          if (live.DefaultVersion !== version) await setDefault(Name, version);
        }
        if ("Tags" in patch) {
          await writeTags("Document", Name, params.Tags ?? {});
        }
      }),

    delete: async ({ Name }, _state, context) =>
      keepContext(context, async () => {
        if (!(await findVersion(Name, DEFAULT))) return;
        const deleting = `Systems Manager to delete the document ${Name}`;
        if (context?.deleting) throw waiting(deleting, context);
        // AWS says both that it refuses a document with associations and that
        // it deletes them with it. They can be those of someone else.
        const association = await findAssociationId("Name", Name);
        if (association) {
          // A list can still have an association that deploy just deleted.
          if (Number(context?.waits ?? 0) < STALE_READS) {
            throw waiting(
              `the delete of the association ${association} of the document ${Name}`,
              context,
            );
          }
          throw new ResourceDeletionRefusedError(
            `The document ${Name} still has the association ${association}, which AWS could delete together with the document. Delete its associations first, then try again.`,
          );
        }
        try {
          // Without a version, this deletes every version.
          await systemsManagerClient().deleteDocument({ Name });
        } catch (error) {
          const known = documentError(error);
          if (known?.kind === "not found") return;
          if (known?.kind === "refused") {
            throw new ResourceDeletionRefusedError(
              `Systems Manager refused to delete the document ${Name}: ${messageOf(error)} Stop sharing the document and delete its associations, then try again.`,
              { cause: error },
            );
          }
          throw mapToStandardError(error, { known });
        }
        throw waiting(deleting, context, { deleting: true });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this SystemsManagerDocument would delete all of its versions.";
      }
      const removed =
        desired &&
        NOT_REMOVABLE.find(
          (name) => previous[name] !== undefined && desired[name] === undefined,
        );
      return removed
        ? `AWS doesn't document what a new version has when it leaves out ${removed}. Set ${removed} to the value that you want instead of removing it.`
        : undefined;
    },

    deriveParams: async ({ config }) => ({
      ContentSha256: contentHash(
        await readContentFile(config.ContentFile as string),
        config.DocumentFormat ?? "JSON",
      ),
    }),
  });

export type SystemsManagerDocumentInstance = InstanceType<
  typeof SystemsManagerDocument
>;

type Params = SystemsManagerDocumentUpdateParams;
type LiveVersion = DescribeDocumentOutput["Document"];
type Selector = { DocumentVersion: string } | { VersionName: string };
type Context = Parameters<typeof waiting>[1];

const DEFAULT: Selector = { DocumentVersion: "$DEFAULT" };
const LATEST: Selector = { DocumentVersion: "$LATEST" };

/** How often a list can still have an association that is gone. */
const STALE_READS = 3;

const takenMessage = (name: string) =>
  `A Systems Manager document named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the document. Delete it and deploy again only if it is yours and nothing uses it. Otherwise choose another name.`;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const formatOf = (params: Pick<Params, "DocumentFormat">) =>
  params.DocumentFormat ?? "JSON";

/** The blueprint gives this error another kind, for calls that name a document in passing. */
const documentError = (error: unknown) =>
  errorMetadata(error)?.code === "InvalidDocument"
    ? { kind: "not found" as const }
    : knownError(error);

async function readContentFile(file: string): Promise<string> {
  const content = await readFile(fromProjectRoot(file), "utf8");
  const size = Buffer.byteLength(content);
  if (size === 0 || size > 65_536) {
    throw new Error(
      `The Systems Manager document in ${file} has ${size} bytes. Expected 1 byte to 64 KB.`,
    );
  }
  return content;
}

/**
 * Reads the document to send. An interrupted deploy goes on with the params
 * that it recorded, so the file must still have the recorded hash.
 */
async function readContent(params: Params): Promise<string> {
  const content = await readContentFile(params.ContentFile);
  if (contentHash(content, formatOf(params)) !== params.ContentSha256) {
    throw new Error(
      `The file ${params.ContentFile} changed after the deploy started. Deploy again.`,
    );
  }
  return content;
}

/**
 * Returns the hash of a document. It is the same for a JSON text with other
 * white space or another order of its keys, and for a text with other line
 * ends, because AWS can return the document in such a form.
 */
function contentHash(content: string, format: string): string {
  let text = content.replaceAll("\r\n", "\n").trimEnd();
  if (format === "JSON") {
    try {
      text = sortedJson.encode(JSON.parse(content));
    } catch {
      // AWS refuses the document, and says what is wrong.
    }
  }
  return createHash("sha256").update(text).digest("hex");
}

/** Returns undefined if the document doesn't exist, or has no such version. */
async function findVersion(
  Name: string,
  selector: Selector,
): Promise<LiveVersion | undefined> {
  try {
    const { Document } = await systemsManagerClient().describeDocument({
      Name,
      ...selector,
    });
    return Document;
  } catch (error) {
    const known = documentError(error);
    if (known?.kind === "not found") return undefined;
    // The document exists without a version of that name or number.
    if (errorMetadata(error)?.code === "InvalidDocumentVersion") {
      if (selector !== DEFAULT) return undefined;
    }
    throw mapToStandardError(error, { known });
  }
}

function checkActive(live: LiveVersion, context: Context): void {
  const subject = `version ${live.DocumentVersion} of the document ${live.Name}`;
  if (live.Status === "Failed") {
    throw new Error(
      `Systems Manager reports that ${subject} failed: ${live.StatusInformation ?? "no reason given"}. Fix the cause in the file of the document. If the document has no other version, destroy it before you deploy again.`,
    );
  }
  checkState(
    subject,
    live.Status,
    { changing: ["Creating", "Updating", "Deleting"], failed: [] },
    context,
  );
}

/** Returns the settings of a version that config sets, with its content hash. */
async function versionSettings(
  live: LiveVersion,
  params: Partial<Params> | undefined,
) {
  let Content: string;
  try {
    ({ Content } = await systemsManagerClient().getDocument({
      Name: live.Name,
      DocumentVersion: live.DocumentVersion,
      DocumentFormat: live.DocumentFormat,
    }));
  } catch (error) {
    throw mapToStandardError(error, { known: documentError(error) });
  }
  const DocumentFormat = live.DocumentFormat ?? "JSON";
  return {
    ContentSha256: contentHash(Content, DocumentFormat),
    DocumentFormat,
    ...observedSettings<Pick<Params, (typeof OBSERVED)[number]>>(
      OBSERVED,
      live,
      params as Params | undefined,
    ),
  };
}

/**
 * Returns the version with the settings of config. Makes one only if there is
 * none, because an interrupted update can have made it, and AWS refuses two
 * versions with the same content.
 */
async function wantedVersion(
  Name: string,
  patch: object,
  params: Params,
  context: Context,
): Promise<string> {
  if (typeof context?.version === "string") return context.version;
  const { VersionName } = params;
  const live = await findVersion(Name, VersionName ? { VersionName } : LATEST);
  // Attachments can't be read, so a version can't show that it has them.
  if (live && !("Attachments" in patch)) {
    const settings = await versionSettings(live, params);
    const wanted: Partial<Params> = {
      ...params,
      DocumentFormat: formatOf(params),
    };
    const same = Object.entries(settings).every(([name, value]) =>
      sameValue(value, wanted[name as keyof Params]),
    );
    if (same) return live.DocumentVersion;
  }
  if (live && VersionName) {
    throw new Error(
      `Version ${live.DocumentVersion} of the document ${Name} already has the name ${VersionName}, and AWS can't change a version. Set VersionName to another name.`,
    );
  }
  const version = await makeVersion(Name, params);
  throw waiting(`version ${version} of the document ${Name}`, context, {
    version,
  });
}

/** Adds a version that isn't the default one yet, and returns its number. */
async function makeVersion(Name: string, params: Params): Promise<string> {
  const latest = await findVersion(Name, LATEST);
  if (!latest) {
    throw new ResourceNotFoundError("SystemsManagerDocument was not found");
  }
  if (!params.Attachments && latest.AttachmentsInformation?.length) {
    throw new Error(
      `The document ${Name} has attachments that your code doesn't have, and a new version could lose them. Add them to Attachments first.`,
    );
  }
  const Content = await readContent(params);
  try {
    const { DocumentDescription } = await systemsManagerClient().updateDocument(
      {
        Name,
        // AWS makes a version only from the latest one.
        DocumentVersion: latest.DocumentVersion,
        Content,
        DocumentFormat: formatOf(params),
        VersionName: params.VersionName,
        Attachments: params.Attachments,
        // AWS doesn't say what a version without these gets, so the values that
        // someone else set are sent again.
        DisplayName: params.DisplayName ?? latest.DisplayName,
        TargetType: params.TargetType ?? latest.TargetType,
        CloudProviders: params.CloudProviders ?? latest.CloudProviders,
      },
    );
    if (!DocumentDescription?.DocumentVersion) {
      throw new Error(
        `Systems Manager returned no number for the new version of the document ${Name}. Deploy again.`,
      );
    }
    return DocumentDescription.DocumentVersion;
  } catch (error) {
    if (errorMetadata(error)?.code === "DuplicateDocumentContent") {
      throw new Error(
        `Systems Manager refused a new version of the document ${Name}, because another version has the same content: ${messageOf(error)} Change something in the file of the document too, such as its description.`,
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known: documentError(error) });
  }
}

async function setDefault(
  Name: string,
  DocumentVersion: string,
): Promise<void> {
  try {
    await systemsManagerClient().updateDocumentDefaultVersion({
      Name,
      DocumentVersion,
    });
  } catch (error) {
    throw mapToStandardError(error, { known: documentError(error) });
  }
}
