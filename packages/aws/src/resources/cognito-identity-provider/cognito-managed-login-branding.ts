// Checking level: untested
import * as v from "valibot";
import { isUnknownAfterApply, resource } from "@notation/resource";
import { errorMetadata } from "@notation/blueprints-core";
import type { DescribeManagedLoginBrandingOutput } from "@notation/blueprints-aws-cognito-identity-provider";
import type { AwsDocument } from "@notation/blueprints-aws-cognito-identity-provider/managed-login-branding";
import { isSet, knownValue } from "src/resources/utils/config-params";
import {
  callError,
  createError,
  isNotFound,
  readError,
} from "src/resources/utils/cognito-errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { cognitoIdentityProviderClient } from "./client";
import { CognitoUserPool } from "./cognito-user-pool";
import { CognitoUserPoolClient } from "./cognito-user-pool-client";

const values = (
  await optionalPackage(
    "cognito-identity-provider",
    () =>
      import("@notation/blueprints-aws-cognito-identity-provider/managed-login-branding"),
  )
).values;

const json: v.GenericSchema<AwsDocument> = v.lazy(() =>
  v.union([
    v.null(),
    v.boolean(),
    v.number(),
    v.string(),
    v.array(json),
    v.record(v.string(), json),
  ]),
);

const settings = v.pipe(
  v.record(v.string(), json),
  v.check(
    (value) => Object.keys(value).length > 0,
    "Expected at least one setting. Leave out Settings for the style of Cognito",
  ),
);

const asset = v.strictObject({
  Category: v.picklist(values["Assets[].Category"]),
  /** `DYNAMIC` follows the setting of the browser. */
  ColorMode: v.picklist(values["Assets[].ColorMode"]),
  Extension: v.picklist(values["Assets[].Extension"]),
  /** The file as Base64. */
  Bytes: v.pipe(
    v.string(),
    v.check((text) => {
      const bytes = Buffer.from(text, "base64");
      return (
        bytes.length > 0 &&
        bytes.length <= 1_000_000 &&
        bytes.toString("base64") === text
      );
    }, "Expected a file of at most 1,000,000 bytes as Base64"),
  ),
});

type Asset = v.InferOutput<typeof asset>;

const place = ({
  Category,
  ColorMode,
}: {
  Category?: string;
  ColorMode?: string;
}) => `${Category} ${ColorMode}`;

const assets = v.pipe(v.array(asset), v.maxLength(40));

export type CognitoManagedLoginBrandingKey = {
  UserPoolId: string;
  ManagedLoginBrandingId: string;
};

export type CognitoManagedLoginBrandingUpdateParams = {
  ManagedLoginBrandingName?: string;
  Settings?: Record<string, AwsDocument>;
  Assets?: Asset[];
};

export type CognitoManagedLoginBrandingSchema = {
  Key: CognitoManagedLoginBrandingKey;
  CreateParams: {
    UserPoolId: string;
    ClientId: string;
  } & CognitoManagedLoginBrandingUpdateParams;
  UpdateParams: CognitoManagedLoginBrandingUpdateParams;
  ReadResult: {};
};

const cognitoManagedLoginBranding = resource<CognitoManagedLoginBrandingSchema>(
  {
    type: "aws/cognito-identity-provider/CognitoManagedLoginBranding",
    provider: "@notation/aws/resources/cognito-identity-provider",
    deletes: "style of the sign-in pages",
    untested: true,
    // The style belongs to the pool, and is assigned to the client.
    blocksDeleteOf: [CognitoUserPool.type, CognitoUserPoolClient.type],
  },
);

const cognitoManagedLoginBrandingSchema =
  cognitoManagedLoginBranding.defineSchema({
    UserPoolId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.string(),
    },
    ManagedLoginBrandingId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** The app client whose sign-in pages get the style. It can have one. */
    ClientId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    ManagedLoginBrandingName: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.string(),
        v.regex(
          /^[\w\s+=,.@-]{1,128}$/,
          "Expected 1 to 128 letters, digits, spaces and _ + = , . @ -",
        ),
      ),
    },
    /** All the settings that differ from the style of Cognito. */
    Settings: { propertyType: "param", presence: "optional", value: settings },
    /**
     * The images, which need Settings. Cognito can replace one later, but not
     * remove it.
     */
    Assets: {
      propertyType: "param",
      presence: "optional",
      sensitive: { path: ["*", "Bytes"] },
      value: assets,
    },
  } as const);

/**
 * Untested. Replacement is disabled. The style of the managed sign-in pages of
 * an app client. Create fails when the client has a style, and deploy never
 * takes over a style that it didn't create. Delete succeeds when the style or
 * the pool is already gone.
 *
 * Without Settings, a new style looks like Cognito's own. Deploy then keeps what
 * someone sets in the editor of the console.
 *
 * Follows the blueprint `aws/cognito-identity-provider/managed-login-branding` at version 1.0.0.
 */
export const CognitoManagedLoginBranding =
  cognitoManagedLoginBrandingSchema.defineOperations({
    create: async (params) => {
      checkSettings(params);
      try {
        const { ManagedLoginBranding } =
          await cognitoIdentityProviderClient().createManagedLoginBranding({
            UserPoolId: params.UserPoolId,
            ClientId: params.ClientId,
            ManagedLoginBrandingName: params.ManagedLoginBrandingName,
            ...styleToSend(params.Settings, params.Assets),
          });
        if (!ManagedLoginBranding?.ManagedLoginBrandingId) {
          throw new Error(
            "Create did not return ManagedLoginBrandingId. Check the styles of the user pool before you deploy again.",
          );
        }
        return {
          ManagedLoginBrandingId: ManagedLoginBranding.ManagedLoginBrandingId,
        };
      } catch (error) {
        if (
          errorMetadata(error)?.code === "ManagedLoginBrandingExistsException"
        ) {
          throw new Error(
            `The app client ${params.ClientId} already has a style, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, delete the style in Cognito if you don't need it, and deploy again.`,
            { cause: error },
          );
        }
        throw createError(error);
      }
    },

    // ClientId is left out, because Cognito doesn't return it.
    read: async (key, _context, params) => {
      const live = await describe(key);
      return {
        UserPoolId: key.UserPoolId,
        ManagedLoginBrandingId: key.ManagedLoginBrandingId,
        ...(params?.ManagedLoginBrandingName !== undefined && {
          ManagedLoginBrandingName: live.ManagedLoginBrandingName ?? null,
        }),
        ...(params?.Settings && { Settings: live.Settings ?? {} }),
        ...(params?.Assets && {
          Assets: observedAssets(live.Assets, params.Assets),
        }),
      };
    },

    // An update replaces all the settings, and refuses a request without them.
    // It keeps the name and each image that it leaves out.
    update: async (key, patch, params) => {
      checkSettings(params);
      let { Settings } = params;
      if (!Settings && !("Settings" in patch)) {
        Settings = (await describe(key)).Settings as typeof Settings;
      }
      try {
        await cognitoIdentityProviderClient().updateManagedLoginBranding({
          UserPoolId: key.UserPoolId,
          ManagedLoginBrandingId: key.ManagedLoginBrandingId,
          ManagedLoginBrandingName: params.ManagedLoginBrandingName,
          ...styleToSend(
            Settings,
            "Assets" in patch ? params.Assets : undefined,
          ),
        });
      } catch (error) {
        throw callError(error);
      }
    },

    delete: async (key) => {
      try {
        await cognitoIdentityProviderClient().deleteManagedLoginBranding({
          UserPoolId: key.UserPoolId,
          ManagedLoginBrandingId: key.ManagedLoginBrandingId,
        });
      } catch (error) {
        if (isNotFound(error)) return;
        throw callError(error);
      }
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this CognitoManagedLoginBranding deletes the style, and the sign-in pages of the app client don't work until it has a new one.";
      }
      if (!desired) return undefined;
      if (
        previous.ManagedLoginBrandingName !== undefined &&
        desired.ManagedLoginBrandingName === undefined
      ) {
        return "Cognito keeps the ManagedLoginBrandingName when an update leaves it out. Set it back or to another name.";
      }
      if (isUnknownAfterApply(desired.Assets)) return undefined;
      const places = new Set(desired.Assets?.map(place));
      const removed = previous.Assets?.find(
        (entry) => !places.has(place(entry)),
      );
      return removed
        ? `Cognito can't remove the image ${removed.Category} for the color mode ${removed.ColorMode} from a style. Put it back in Assets, or set another image there.`
        : undefined;
    },

    // The schema of a sensitive param can't say what is wrong.
    deriveParams: ({ config }) => {
      const list = knownValue(config, "Assets");
      if (Array.isArray(list)) {
        checkPlaces(list);
        if (!isSet(config, "Settings")) checkSettings({ Assets: list });
      }
      return {};
    },
  });

export type CognitoManagedLoginBrandingInstance = InstanceType<
  typeof CognitoManagedLoginBranding
>;

/** Throws if two images are for the same place. */
function checkPlaces(list: Asset[]): void {
  const places = list.map(place);
  const twice = places.find((name, index) => places.indexOf(name) !== index);
  if (!twice) return;
  throw new Error(
    `Assets has two images for ${twice}. Expected one for each Category and ColorMode.`,
  );
}

type LiveBranding = DescribeManagedLoginBrandingOutput["ManagedLoginBranding"];

/** Throws if config has images and no settings. */
function checkSettings(config: { Settings?: unknown; Assets?: unknown }): void {
  const { Settings, Assets } = config;
  if (Settings || !Array.isArray(Assets) || Assets.length === 0) return;
  throw new Error(
    "Assets needs Settings, because Cognito's own style can't have images. Set Settings to the JSON that the editor in the Cognito console exports.",
  );
}

/**
 * Cognito takes either the settings with their images, or its own style without
 * images, and needs one of them.
 */
const styleToSend = (
  Settings: AwsDocument | undefined,
  Assets: Asset[] | undefined,
) =>
  Settings
    ? { Settings, Assets: assetsToSend(Assets) }
    : { UseCognitoProvidedValues: true };

const assetsToSend = (list: Asset[] | undefined) =>
  list?.map(({ Bytes, ...entry }) => ({
    ...entry,
    Bytes: new Uint8Array(Buffer.from(Bytes, "base64")),
  }));

/** Returns the live images at the places that config sets, in its order. */
const observedAssets = (
  live: NonNullable<LiveBranding>["Assets"],
  sent: Asset[],
) =>
  sent.flatMap((entry) => {
    const actual = live?.find((other) => place(other) === place(entry));
    return actual
      ? [
          {
            Category: entry.Category,
            ColorMode: entry.ColorMode,
            Extension: actual.Extension,
            Bytes: actual.Bytes
              ? Buffer.from(actual.Bytes).toString("base64")
              : entry.Bytes,
          },
        ]
      : [];
  });

async function describe(
  key: CognitoManagedLoginBrandingKey,
): Promise<NonNullable<LiveBranding>> {
  try {
    const { ManagedLoginBranding } =
      await cognitoIdentityProviderClient().describeManagedLoginBranding({
        UserPoolId: key.UserPoolId,
        ManagedLoginBrandingId: key.ManagedLoginBrandingId,
      });
    return ManagedLoginBranding!;
  } catch (error) {
    throw readError(error, "CognitoManagedLoginBranding");
  }
}
