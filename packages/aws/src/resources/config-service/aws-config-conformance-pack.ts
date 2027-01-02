// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  isUnknownAfterApply,
  resource,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import type {
  DescribeConformancePacksOutput,
  DescribeConformancePackStatusOutput,
} from "@notation/blueprints-aws-config-service";
import { awsConfigClient } from "src/resources/config-service/client";
import { change, orMissing, removedParam } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { inConfigForm } from "src/resources/utils/same-form";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import {
  beingDeleted,
  keptSetting,
  readOnly,
  readTags,
  setTags,
  takeoverRefusal,
} from "./shared";

await optionalPackage(
  "config-service",
  () => import("@notation/blueprints-aws-config-service/conformance-pack"),
);

const NAME = "AWSConfigConformancePack";

const inputParametersValue = v.pipe(
  v.array(
    v.strictObject({
      /** Constraint: 0 to 255 characters */
      ParameterName: v.pipe(v.string(), v.maxLength(255)),
      /** Constraint: 0 to 4096 characters */
      ParameterValue: v.pipe(v.string(), v.maxLength(4096)),
    }),
  ),
  v.maxLength(330),
);

const documentValue = v.strictObject({
  /** The name or the ARN of the document. */
  DocumentName: v.pipe(v.string(), v.regex(/^[a-zA-Z0-9_\-.:/]{3,200}$/)),
  /** A number, `$LATEST` or `$DEFAULT`. */
  DocumentVersion: v.optional(
    v.pipe(v.string(), v.regex(/^(\$LATEST|\$DEFAULT|[1-9][0-9]*)$/)),
  ),
});

const sourceValue = v.strictObject({
  /** The identifier of the managed pack. */
  SourceIdentifier: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
});

const scopeValue = v.strictObject({
  TagKey: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  TagValue: v.optional(v.pipe(v.string(), v.maxLength(256))),
});

export type AWSConfigConformancePackKey = {
  ConformancePackName: string;
};

export type AWSConfigConformancePackUpdateParams = {
  TemplateBody?: string;
  TemplateS3Uri?: string;
  TemplateSSMDocumentDetails?: v.InferOutput<typeof documentValue>;
  Source?: v.InferOutput<typeof sourceValue>;
  DeliveryS3Bucket?: string;
  DeliveryS3KeyPrefix?: string;
  ConformancePackInputParameters?: v.InferOutput<typeof inputParametersValue>;
  Scope?: v.InferOutput<typeof scopeValue>;
  Tags?: Tags;
};

export type AWSConfigConformancePackCreateParams = AWSConfigConformancePackKey &
  AWSConfigConformancePackUpdateParams;

export type AWSConfigConformancePackReadResult = {
  ConformancePackArn?: string;
};

export type AWSConfigConformancePackSchema = {
  Key: AWSConfigConformancePackKey;
  CreateParams: AWSConfigConformancePackCreateParams;
  UpdateParams: AWSConfigConformancePackUpdateParams;
  ReadResult: AWSConfigConformancePackReadResult;
};

const awsConfigConformancePack = resource<AWSConfigConformancePackSchema>({
  type: "aws/config-service/AWSConfigConformancePack",
  provider: "@notation/aws/resources/config-service",
  deletes: "rules, remediations and evaluation results",
  requireCreateResult: true,
  untested: true,
});

const awsConfigConformancePackItems = {
  /**
   * The name of the pack.
   *
   * Constraint: 1 to 256 characters, matching ^[a-zA-Z][-a-zA-Z0-9]*$
   */
  ConformancePackName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.maxLength(256),
      v.regex(
        /^[a-zA-Z][-a-zA-Z0-9]*$/,
        "Expected a letter, then letters, digits and hyphens",
      ),
    ),
  },
  /**
   * The template of the pack, as YAML. It must not contain secrets. Deploy can't notice a change of it outside deploy.
   *
   * Constraint: 1 to 51200 characters
   */
  TemplateBody: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(51_200)),
  },
  /**
   * The place of the template in S3, such as `s3://bucket/pack.yaml`. Deploy can't notice a change of the file.
   *
   * Constraint: 1 to 1024 characters, matching ^s3://
   */
  TemplateS3Uri: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(1024), v.regex(/^s3:\/\//)),
  },
  /** The document of AWS Systems Manager that has the template. */
  TemplateSSMDocumentDetails: {
    propertyType: "param",
    presence: "optional",
    value: documentValue,
  },
  /** The managed pack of AWS, in place of a template. It can't change. */
  Source: {
    propertyType: "param",
    presence: "optional",
    value: sourceValue,
  },
  /** The bucket in which AWS Config keeps the template. */
  DeliveryS3Bucket: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(63)),
  },
  /** The start of the key in `DeliveryS3Bucket`. */
  DeliveryS3KeyPrefix: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(1024)),
  },
  /**
   * The values for the parameters of the template. They must not contain secrets.
   *
   * Constraint: 0 to 330 entries
   */
  ConformancePackInputParameters: {
    propertyType: "param",
    presence: "optional",
    value: inputParametersValue,
  },
  /** The tag of the resources whose changes make the rules run. */
  Scope: {
    propertyType: "param",
    presence: "optional",
    value: scopeValue,
  },
  /**
   * The tags of the pack.
   *
   * Constraint: 0 to 50 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The ARN of the pack. */
  ConformancePackArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

/** Where the rules of a pack come from. A pack has one of them. */
const SOURCES = [
  "TemplateBody",
  "TemplateS3Uri",
  "TemplateSSMDocumentDetails",
  "Source",
] as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = [
  "DeliveryS3Bucket",
  "DeliveryS3KeyPrefix",
  "ConformancePackInputParameters",
  "Scope",
] as const;

const CHANGING = [
  "CREATE_IN_PROGRESS",
  "UPDATE_IN_PROGRESS",
  "DELETE_IN_PROGRESS",
];

type Params = AWSConfigConformancePackUpdateParams;
type Pack = NonNullable<
  DescribeConformancePacksOutput["ConformancePackDetails"]
>[number];
type Status = NonNullable<
  DescribeConformancePackStatusOutput["ConformancePackStatusDetails"]
>[number];
type Context = ResourceOperationContext | undefined;

/** The packs that this process created and whose result no read has seen yet. */
const created = new Set<string>();

/**
 * Untested. Replacement is disabled. Deploys a set of AWS Config rules and
 * their remediations. Deploy reads the pack before it creates it, and refuses
 * one that exists. If someone else creates it between the read and the create,
 * deploy overwrites it.
 *
 * Follows the blueprint `aws/config-service/conformance-pack` at version 1.0.0.
 */
export const AWSConfigConformancePack = refuseCredentials(
  awsConfigConformancePack
    .defineSchema(awsConfigConformancePackItems)
    .defineOperations({
      create: async (params) => {
        const name = params.ConformancePackName;
        checkSource(params);
        if (await orMissing(readPack(name))) {
          const status = await readStatus(name);
          throw status?.ConformancePackState === "DELETE_IN_PROGRESS"
            ? beingDeleted("conformance pack", name)
            : takeoverRefusal(NAME, name);
        }
        try {
          await awsConfigClient().putConformancePack({
            ...packRequest(name, params),
            Tags: tagList(params.Tags, "Key", "Value"),
          });
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
        created.add(name);
      },

      // Deploy records the pack before this read, so the wait for a new pack is
      // here. The pack stays recorded if it fails, and the next deploy updates it.
      read: async (key, context, params) => {
        const name = key.ConformancePackName;
        const live = await readPack(name);
        const status = await readStatus(name);
        if (isChanging(status, context, created.has(name))) {
          throw waiting(`AWS Config to deploy the pack ${name}`, context);
        }
        const isNew = created.delete(name);
        const failed = isFailed(status);
        if (failed && isNew) throw failure(name, status);
        const source = SOURCES.find((param) => params?.[param] !== undefined);
        return {
          ...key,
          ...observedSettings<Params>(
            [
              "TemplateSSMDocumentDetails",
              "Source",
              "DeliveryS3Bucket",
              "DeliveryS3KeyPrefix",
              "ConformancePackInputParameters",
            ],
            live as Params,
            params,
          ),
          ...(params?.Scope && {
            Scope: inConfigForm(params.Scope, live.Scope) as Params["Scope"],
          }),
          // A failed pack lacks rules. Without its template, deploy takes it for
          // a change and deploys the pack again.
          ...(failed && source && { [source]: null }),
          Tags: await readTags(NAME, live.ConformancePackArn),
          ConformancePackArn: live.ConformancePackArn,
        };
      },

      update: async (
        { ConformancePackName: name },
        patch,
        params,
        _s,
        context,
      ) =>
        keepContext(context, async () => {
          if (context?.sent) await checkUpdate(name, context);
          const live = await readPack(name);
          if (
            !context?.sent &&
            Object.keys(patch).some((param) => param !== "Tags")
          ) {
            await updatePack(name, patch, params, live, context);
          }
          if ("Tags" in patch) {
            await setTags(NAME, live.ConformancePackArn, params.Tags ?? {});
          }
        }),

      delete: async ({ ConformancePackName: name }, _state, context) =>
        keepContext(context, async () => {
          const pack = await orMissing(readPack(name));
          const status = pack && (await readStatus(name));
          if (!pack) return;
          const state = status?.ConformancePackState;
          if (context?.deleting && state === "DELETE_FAILED") {
            throw failure(name, status);
          }
          if (!context?.deleting && state !== "DELETE_IN_PROGRESS") {
            await deletePack(name, context);
          }
          throw waiting(`AWS Config to delete the pack ${name}`, context, {
            deleting: true,
          });
        }),

      rejectChange: (previous, desired, { replace }) => {
        if (replace) {
          return `Replacing this ${NAME} would delete its rules, remediations and evaluation results.`;
        }
        if (!desired || isUnknownAfterApply(desired)) return undefined;
        const removed = removedParam(previous, desired, KEPT);
        if (removed) return keptSetting("conformance pack", removed);
        return isUnknownAfterApply(previous.Source) ||
          isUnknownAfterApply(desired.Source) ||
          sameSource(previous.Source, desired.Source)
          ? undefined
          : OTHER_SOURCE;
      },
    }),
  {
    reason:
      "AWS Config returns the parameters of a pack as plain text, and Notation would store the secret in its state.",
  },
);

export type AWSConfigConformancePackInstance = InstanceType<
  typeof AWSConfigConformancePack
>;

function checkSource(params: Params): void {
  const set = SOURCES.filter((name) => params[name] !== undefined);
  if (set.length === 1) return;
  throw new Error(
    `A conformance pack needs exactly one of ${SOURCES.join(", ")}. The config has ${set.join(" and ") || "none"}.`,
  );
}

const OTHER_SOURCE =
  "AWS doesn't document whether an update can change the Source of a conformance pack. Declare a pack with another resource ID and name for that.";

/** Two identifiers only differ for sure if both are known. */
function sameSource(one: Params["Source"], other: Params["Source"]): boolean {
  if (!one || !other) return !one && !other;
  const ids = [one.SourceIdentifier, other.SourceIdentifier];
  return ids[0] === ids[1] || ids.some((id) => typeof id !== "string");
}

const packRequest = (ConformancePackName: string, params: Params) => ({
  ConformancePackName,
  TemplateBody: params.TemplateBody,
  TemplateS3Uri: params.TemplateS3Uri,
  TemplateSSMDocumentDetails: params.TemplateSSMDocumentDetails,
  Source: params.Source,
  DeliveryS3Bucket: params.DeliveryS3Bucket,
  DeliveryS3KeyPrefix: params.DeliveryS3KeyPrefix,
  ConformancePackInputParameters: params.ConformancePackInputParameters,
  Scope: params.Scope,
});

const readPack = (name: string): Promise<Pack> =>
  readOnly(NAME, async () => {
    const output = await awsConfigClient().describeConformancePacks({
      ConformancePackNames: [name],
    });
    return output.ConformancePackDetails;
  });

/** Returns undefined if AWS Config has no status for the pack. */
const readStatus = (name: string): Promise<Status | undefined> =>
  orMissing(
    readOnly(NAME, async () => {
      const output = await awsConfigClient().describeConformancePackStatus({
        ConformancePackNames: [name],
      });
      return output.ConformancePackStatusDetails;
    }),
  );

const isFailed = (status: Status | undefined) =>
  status?.ConformancePackState?.endsWith("_FAILED") ?? false;

/** A change can take a moment to show in the status. */
const STALE_READS = 5;

const isChanging = (
  status: Status | undefined,
  context: Context,
  changed: boolean,
) =>
  status
    ? CHANGING.includes(status.ConformancePackState ?? "")
    : changed && Number(context?.waits ?? 0) < STALE_READS;

const failure = (name: string, status: Status | undefined) =>
  new Error(
    `AWS Config reports ${status?.ConformancePackState} for the conformance pack ${name}. ${status?.ConformancePackStatusReason ?? "It gave no reason."} Fix the cause, then deploy again.`,
  );

const requestedAt = (status: Status | undefined) =>
  status?.LastUpdateRequestedTime?.toISOString();

async function updatePack(
  name: string,
  patch: object,
  params: Params,
  live: Pack,
  context: Context,
): Promise<never> {
  const removed = KEPT.find(
    (param) => param in patch && params[param] === undefined,
  );
  if (removed) throw new Error(keptSetting("conformance pack", removed));
  checkSource(params);
  const source = live.Source as Params["Source"];
  if (
    live.Type === (params.Source ? "CUSTOM" : "MANAGED") ||
    (source && !sameSource(source, params.Source))
  ) {
    throw new Error(OTHER_SOURCE);
  }
  const before = requestedAt(await readStatus(name));
  // AWS doesn't say what an update does to a setting that it leaves out.
  const sent: Params = { ...params };
  for (const param of KEPT) {
    Object.assign(sent, { [param]: params[param] ?? live[param] });
  }
  try {
    await awsConfigClient().putConformancePack(packRequest(name, sent));
  } catch (error) {
    throw busy(error, name) ?? mapToStandardError(error);
  }
  throw waiting(`AWS Config to update the pack ${name}`, context, {
    sent: true,
    ...(before && { before }),
  });
}

/** Waits for the update that an earlier attempt sent, and fails if it failed. */
async function checkUpdate(
  name: string,
  context: ResourceOperationContext,
): Promise<void> {
  const status = await readStatus(name);
  const checks = Number(context.checks ?? 0);
  const stale =
    checks < STALE_READS && (!status || requestedAt(status) === context.before);
  if (stale || isChanging(status, context, false)) {
    throw waiting(`AWS Config to update the pack ${name}`, context, {
      checks: checks + 1,
    });
  }
  if (isFailed(status)) throw failure(name, status);
}

/** AWS Config refuses a change while it still works on an earlier one. */
function busy(error: unknown, name: string) {
  if (matchError(error)?.code !== "ResourceInUseException") return undefined;
  return new ResourceOperationPendingError(
    `Waiting for an earlier change of the pack ${name}: ${(error as Error).message}`,
    { retryAfterMs: 15_000, cause: error },
  );
}

async function deletePack(name: string, context: Context): Promise<void> {
  const client = awsConfigClient();
  try {
    await change(() =>
      client.deleteConformancePack({ ConformancePackName: name }),
    );
  } catch (error) {
    if (matchError(error)?.kind === "not found") return;
    throw busy(error, name) ?? error;
  }
}
