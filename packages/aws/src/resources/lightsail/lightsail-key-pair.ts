// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { tagsValue } from "src/resources/tags";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import type { Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { lightsailClient } from "./client";
import {
  createNamed,
  deleteNamed,
  findNamed,
  liveTags,
  makeChanges,
  nameValue,
  optional,
  output,
  required,
  tagChanges,
  tagRequest,
  type Context,
} from "./shared";

export type LightsailKeyPairKey = { KeyPairName: string };
export type LightsailKeyPairUpdateParams = { Tags?: Tags };
export type LightsailKeyPairCreateParams = LightsailKeyPairKey &
  LightsailKeyPairUpdateParams & { PublicKeyBase64: string };
export type LightsailKeyPairReadResult = { Fingerprint?: string; Arn?: string };

export type LightsailKeyPairSchema = {
  Key: LightsailKeyPairKey;
  CreateParams: LightsailKeyPairCreateParams;
  UpdateParams: LightsailKeyPairUpdateParams;
  ReadResult: LightsailKeyPairReadResult;
};

export type LightsailGeneratedKeyPairSchema = Omit<
  LightsailKeyPairSchema,
  "CreateParams"
> & { CreateParams: LightsailKeyPairKey & LightsailKeyPairUpdateParams };

const NAME = "LightsailKeyPair";
const GENERATED = "LightsailGeneratedKeyPair";

const fixed = (name: string) =>
  ({
    immutable: true,
    rejectReplace: () =>
      `Lightsail can't change ${name} of a key pair. Set it back, or declare another key pair with its own ID and name. An instance keeps the key that it was created with.`,
  }) as const;

const shared = {
  KeyPairName: {
    ...required,
    ...fixed("KeyPairName"),
    primaryKey: true,
    value: nameValue,
  },
  Tags: { ...optional, default: {}, value: tagsValue },
  Fingerprint: output,
  Arn: output,
} as const;

const lightsailKeyPairSchema = resource<LightsailKeyPairSchema>({
  type: "aws/lightsail/LightsailKeyPair",
  provider: "@notation/aws/resources/lightsail",
  deletes: false,
  requireCreateResult: true,
  readLagsCreate: true,
  untested: true,
}).defineSchema({
  ...shared,
  /** The public key, which starts with `ssh-rsa`. */
  PublicKeyBase64: {
    ...required,
    ...fixed("PublicKeyBase64"),
    value: v.pipe(
      v.string(),
      v.minLength(1),
      // The second form is the start of a PEM file in base64.
      v.check(
        (key) => !/PRIVATE KEY|^LS0tLS1/.test(key),
        "Expected a public key, but this is a private key. Keep the private key out of your code.",
      ),
    ),
  },
} as const);

/**
 * Untested. Replacement is disabled. A public key of your own that new
 * instances accept for SSH. Lightsail and Notation never get the private key.
 *
 * Follows the blueprint `aws/lightsail/key-pair` at version 1.0.0.
 */
export const LightsailKeyPair = lightsailKeyPairSchema.defineOperations({
  create: async ({ KeyPairName, PublicKeyBase64, Tags }, context) => {
    if (!createdKey(context)) {
      await createNamed(
        nameOf(KeyPairName),
        () => findKeyPair(KeyPairName),
        () =>
          lightsailClient().importKeyPair({
            keyPairName: KeyPairName,
            publicKeyBase64: PublicKeyBase64,
          }),
      );
    }
    if (!tagRequest(Tags)) return;
    // The import call takes no tags.
    await finishCreate(NAME, KeyPairName, context, async (current) => {
      const live = await findKeyPair(KeyPairName);
      if (!live) {
        throw waiting(`Lightsail to import ${nameOf(KeyPairName)}`, current);
      }
      await makeChanges(tagChanges(KeyPairName, live, Tags), current);
    });
  },

  read: async ({ KeyPairName }) => {
    checkCreated(NAME, KeyPairName);
    return readKeyPair(NAME, KeyPairName);
  },

  update: ({ KeyPairName }, _patch, { Tags }, _state, context) =>
    updateTags(NAME, KeyPairName, Tags, context),

  delete: ({ KeyPairName }, _state, context) =>
    deleteKeyPair(KeyPairName, context),

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "Replacing this LightsailKeyPair would delete it while the code of other instances can still name it."
      : undefined,
});

export type LightsailKeyPairInstance = InstanceType<typeof LightsailKeyPair>;

const lightsailGeneratedKeyPairSchema =
  resource<LightsailGeneratedKeyPairSchema>({
    type: "aws/lightsail/LightsailGeneratedKeyPair",
    provider: "@notation/aws/resources/lightsail",
    deletes: "key pair, which Lightsail can't make again",
    requireCreateResult: true,
    readLagsCreate: true,
    untested: true,
  }).defineSchema({
    ...shared,
    /** The private key. Lightsail returns it only when it makes the key pair. */
    PrivateKeyBase64: { propertyType: "credential", value: v.string() },
  } as const);

/**
 * Untested. Replacement is disabled. A key pair that Lightsail makes. Its
 * private key is the credential `PrivateKeyBase64`, which another resource
 * takes with `key.credentials.PrivateKeyBase64`. State never holds it.
 *
 * Lightsail can't return the private key again. So the resource that stores it
 * has to be created in the same deploy as the key pair.
 *
 * Follows the blueprint `aws/lightsail/key-pair` at version 1.0.0.
 */
export const LightsailGeneratedKeyPair =
  lightsailGeneratedKeyPairSchema.defineOperations({
    create: async ({ KeyPairName, Tags }) => {
      const { privateKeyBase64 } = await createNamed(
        nameOf(KeyPairName),
        () => findKeyPair(KeyPairName),
        () =>
          lightsailClient().createKeyPair({
            keyPairName: KeyPairName,
            tags: tagRequest(Tags),
          }),
      );
      if (!privateKeyBase64) {
        throw new Error(
          `Lightsail didn't return the private key of ${nameOf(KeyPairName)}. Delete the key pair in Lightsail before you deploy again.`,
        );
      }
      return { PrivateKeyBase64: privateKeyBase64 };
    },

    rotateManually: {
      PrivateKeyBase64:
        "Lightsail can't return the private key of a key pair again, or make another one for it. If you don't have the private key, declare another LightsailGeneratedKeyPair with a new ID and name.",
    },

    read: ({ KeyPairName }) => readKeyPair(GENERATED, KeyPairName),

    update: ({ KeyPairName }, _patch, { Tags }, _state, context) =>
      updateTags(GENERATED, KeyPairName, Tags, context),

    delete: ({ KeyPairName }, _state, context) =>
      deleteKeyPair(KeyPairName, context),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this LightsailGeneratedKeyPair would make another private key, which the instances of this one don't accept. Declare another key pair with its own ID and name instead."
        : undefined,
  });

export type LightsailGeneratedKeyPairInstance = InstanceType<
  typeof LightsailGeneratedKeyPair
>;

const nameOf = (name: string) => `the key pair ${name}`;

const findKeyPair = async (keyPairName: string) =>
  (
    await findNamed(nameOf(keyPairName), () =>
      lightsailClient().getKeyPair({ keyPairName }),
    )
  )?.keyPair;

async function liveKeyPair(type: string, name: string) {
  const live = await findKeyPair(name);
  if (!live) throw new ResourceNotFoundError(`${type} was not found`);
  return live;
}

async function readKeyPair(type: string, KeyPairName: string) {
  const live = await liveKeyPair(type, KeyPairName);
  return {
    KeyPairName,
    Tags: liveTags(live),
    Fingerprint: live.fingerprint,
    Arn: live.arn,
  };
}

const updateTags = (
  type: string,
  name: string,
  tags: Tags | undefined,
  context: Context,
) =>
  keepContext(context, async () => {
    const live = await liveKeyPair(type, name);
    await makeChanges(tagChanges(name, live, tags), context);
  });

const deleteKeyPair = (name: string, context: Context) =>
  deleteNamed(nameOf(name), context, {
    find: () => findKeyPair(name),
    remove: () => lightsailClient().deleteKeyPair({ keyPairName: name }),
  });
