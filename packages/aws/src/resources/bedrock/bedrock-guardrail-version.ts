// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { waiting } from "src/resources/utils/wait";
import {
  BedrockGuardrail,
  failureReasons,
  findGuardrail,
} from "./bedrock-guardrail";
import { bedrockClient } from "./client";
import { deleteAndWait } from "./shared";

export type BedrockGuardrailVersionKey = {
  GuardrailId: string;
  Version: string;
};

export type BedrockGuardrailVersionCreateParams = {
  GuardrailId: string;
  Description?: string;
};

export type BedrockGuardrailVersionSchema = {
  Key: BedrockGuardrailVersionKey;
  CreateParams: BedrockGuardrailVersionCreateParams;
  UpdateParams: {};
  ReadResult: {};
};

const bedrockGuardrailVersion = resource<BedrockGuardrailVersionSchema>({
  type: "aws/bedrock/BedrockGuardrailVersion",
  provider: "@notation/aws/resources/bedrock",
  deletes: "version of the guardrail",
  untested: true,
  // The blueprint doesn't say how soon a read finds a new version.
  readLagsCreate: true,
  // The delete of a guardrail deletes its versions.
  blocksDeleteOf: [BedrockGuardrail.type],
});

const fixedParam = (name: string) => () =>
  `A version of a guardrail can't change, and a new one would delete the version that apps use. Set ${name} back, or declare another version with its own ID.`;

const bedrockGuardrailVersionSchema = bedrockGuardrailVersion.defineSchema({
  /** The ID or the ARN of the guardrail. */
  GuardrailId: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(2_048),
      v.regex(
        /^(([a-z0-9]+)|(arn:aws(-[^:]+)?:bedrock:[a-z0-9-]{1,20}:\d{12}:guardrail\/[a-z0-9]+))$/,
        "Expected the ID or the ARN of a guardrail",
      ),
    ),
    rejectReplace: fixedParam("GuardrailId"),
  },
  /** The number that Bedrock assigns, such as `1`. */
  Version: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
    rejectReplace: fixedParam("Description"),
  },
} as const);

/**
 * Untested. Replacement is disabled. A numbered copy of the working draft of a
 * guardrail, which never changes. Deploy doesn't make another one when the
 * guardrail changes.
 *
 * Follows the blueprint `aws/bedrock/guardrail-version` at version 1.0.0.
 */
export const BedrockGuardrailVersion =
  bedrockGuardrailVersionSchema.defineOperations({
    create: async ({ GuardrailId, Description }) => {
      await checkDraft(GuardrailId);
      const bedrock = bedrockClient();
      let version: string | undefined;
      try {
        const output = await bedrock.createGuardrailVersion({
          guardrailIdentifier: GuardrailId,
          description: Description,
        });
        version = output.version;
      } catch (error) {
        const known = matchError(error, bedrock.createGuardrailVersion);
        // Two versions of a guardrail can be declared in one app. This waits if
        // Bedrock is still busy with the other one.
        if (known?.kind === "refused") await checkDraft(GuardrailId);
        throw mapToStandardCreateError(error, { known });
      }
      if (!version || !isNumber(version)) {
        throw new ResourceCreationUnknownError(
          `Bedrock returned the version ${JSON.stringify(version)} for the guardrail ${GuardrailId}, and not a number. Check its versions in Bedrock.`,
        );
      }
      return { Version: version };
    },

    read: async (key, context) => {
      const live = await findVersion(key);
      if (!live) {
        throw new ResourceNotFoundError(
          "BedrockGuardrailVersion was not found",
        );
      }
      if (live.status === "FAILED") {
        throw new Error(
          `Bedrock reports FAILED for ${nameOf(key)}. ${failureReasons(live)} Fix the cause, delete this version in Bedrock and deploy again.`,
        );
      }
      if (live.status !== "READY") {
        throw waiting(`${nameOf(key)}, which is ${live.status}`, context);
      }
      return { GuardrailId: key.GuardrailId, Version: key.Version };
    },

    delete: async (key, _state, context) =>
      deleteAndWait(nameOf(key), context, {
        read: () => findVersion(key),
        busy: (live) =>
          live.status === "READY" || live.status === "FAILED"
            ? undefined
            : `${nameOf(key)}, which is ${live.status}`,
        remove: (live) =>
          bedrockClient().deleteGuardrail({
            guardrailIdentifier: live.guardrailArn,
            guardrailVersion: numbered(key),
          }),
      }),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this BedrockGuardrailVersion would delete the version that apps use."
        : undefined,
  });

export type BedrockGuardrailVersionInstance = InstanceType<
  typeof BedrockGuardrailVersion
>;

const nameOf = (key: BedrockGuardrailVersionKey) =>
  `version ${key.Version} of the guardrail ${key.GuardrailId}`;

const isNumber = (version: string) => /^[1-9]\d*$/.test(version);

/**
 * Returns the number of the version. Without one, Bedrock would read the
 * working draft, or delete the whole guardrail.
 */
function numbered({ GuardrailId, Version }: BedrockGuardrailVersionKey) {
  if (typeof Version === "string" && isNumber(Version)) return Version;
  throw new Error(
    `Expected the number of a version of the guardrail ${GuardrailId}, and not ${JSON.stringify(Version)}.`,
  );
}

async function findVersion(key: BedrockGuardrailVersionKey) {
  const version = numbered(key);
  const live = await findGuardrail(key.GuardrailId, version);
  if (live && live.version !== version) {
    throw new Error(
      `Bedrock returned version ${live.version} for ${nameOf(key)}.`,
    );
  }
  return live;
}

/** Checks that the draft is settled, because a version is a copy of it. */
async function checkDraft(guardrailId: string): Promise<void> {
  const draft = await findGuardrail(guardrailId);
  if (!draft) {
    throw new Error(`The guardrail ${guardrailId} doesn't exist.`);
  }
  if (draft.status === "READY") return;
  if (draft.status === "FAILED") {
    throw new Error(
      `Bedrock reports FAILED for the guardrail ${draft.name}, so deploy doesn't make a version of it. ${failureReasons(draft)}`,
    );
  }
  // Without a context, because there is no version yet.
  throw new ResourceOperationPendingError(
    `Waiting for the guardrail ${draft.name}, which is ${draft.status}`,
    { retryAfterMs: 5_000 },
  );
}
