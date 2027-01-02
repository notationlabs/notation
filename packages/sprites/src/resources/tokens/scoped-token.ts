// Checking level: standard

import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  CreateTokenInput,
  CreateTokenOutput,
} from "@notation/blueprints-sprites/tokens";
import {
  mapToCreatedError,
  mapToStandardCreateError,
  mapToStandardError,
  resource,
  ResourceCreationUnknownError,
} from "@notation/resource";
import { tokens } from "src/api/tokens";

/** The longest lifetime that Sprites accepts, which is a year of 365 days. */
const MAX_TTL = 31_536_000;

const nameSchema = v.pipe(v.string(), v.nonEmpty());

const actionSchema = v.picklist([
  "read",
  "create",
  "exec",
  "fs",
  "console",
  "start",
  "stop",
  "destroy",
  "checkpoint",
  "restore",
  "fork",
  "services",
  "update",
  "automations",
  "proxy",
]);

export type SpriteAction = v.InferOutput<typeof actionSchema>;

type ScopedTokenParams = {
  Description?: string;
  Ttl: number;
  Sprites: Record<string, SpriteAction[]>;
  NamePrefix?: string;
  MaxSprites?: number;
  Labels?: string[];
  Services?: Record<string, number[]>;
};

export type ScopedTokenSchema = {
  Key: { TokenId: string; ExpiresAt: string };
  CreateParams: ScopedTokenParams;
  UpdateParams: {};
  ReadResult: {};
};

const scopedTokenSchema = resource<ScopedTokenSchema>({
  type: "sprites/tokens/ScopedToken",
  provider: "@notation/sprites/resources",
  deletes: false,
  replaceCreatesFirst: true,
}).defineSchema({
  /** A note that the token's errors and your own records can use. */
  Description: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: nameSchema,
  },
  /**
   * How many seconds the token lives, at most 31,536,000, which is a year.
   * Deploy replaces the token in the last third of this time.
   */
  Ttl: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_TTL)),
  },
  /**
   * The actions that the token allows, by the name of the Sprite, or by `*` for
   * every Sprite, including later ones. A named Sprite must exist already. If
   * it's deleted and made again, the token doesn't cover the new one.
   *
   * The param is required, because a token without it can list and revoke every
   * token of the organization.
   */
  Sprites: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.record(nameSchema, v.pipe(v.array(actionSchema), v.minLength(1))),
      v.check(
        (sprites) => Object.keys(sprites).length > 0,
        "Name a Sprite, or use * for every Sprite",
      ),
    ),
  },
  /** What the name of a Sprite must start with. */
  NamePrefix: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: nameSchema,
  },
  /**
   * How many Sprites the token may create in its lifetime. A failed create and
   * a Sprite that has been deleted both count. A replacement starts again at 0.
   */
  MaxSprites: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.number(), v.integer(), v.minValue(1)),
  },
  /** The labels that a Sprite must all have. Such a token can't create Sprites. */
  Labels: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.array(nameSchema), v.minLength(1)),
  },
  /**
   * The service URLs that the token may reach, and on which ports. An empty
   * list allows every port.
   */
  Services: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.record(
      nameSchema,
      v.array(
        v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65_535)),
      ),
    ),
  },
  TokenId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  // The key holds the time because no call returns it later.
  ExpiresAt: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The token's value. Sprites returns it only when it creates the token. */
  Value: { propertyType: "credential", value: v.string() },
} as const);

/**
 * A token for the Sprites API that allows only some actions, on some Sprites,
 * for a limited time. Its value is the credential `Value`, which another
 * resource takes with `token.credentials.Value`. State never holds the value.
 *
 * `SPRITES_TOKEN` must be a token of the organization without an expiry or a
 * limit, because others can't make tokens.
 *
 * Every change replaces the token: deploy makes the new one, updates the
 * resources that take its value, and then revokes the old one. Deploy also
 * replaces a token in the last third of its `Ttl`. A token expires if there is
 * no deploy in that time.
 *
 * Sprites has no call that reads a scoped token, so deploy doesn't notice that
 * somebody revoked it, or that it stopped because the token that made it was
 * revoked. To get a new token, change `Description`. Don't use `notation deploy
 * --replace`, which revokes the old token first.
 *
 * Follows the blueprint `sprites/tokens/token` at version 1.1.0.
 */
export const ScopedToken = scopedTokenSchema.defineOperations({
  // There is no `find`, because Sprites doesn't list scoped tokens.
  create: async (params) => {
    let token: CreateTokenOutput;
    const sentAt = Date.now();
    try {
      token = await tokens.createToken(createRequest(params));
    } catch (error) {
      const mapped = mapToStandardCreateError(error, {
        known: matchError(error, tokens.createToken),
      });
      throw ResourceCreationUnknownError.is(mapped)
        ? lostToken(mapped.message, params.Ttl, mapped)
        : mapped;
    }
    if (!token?.id || !token.token) {
      const error = mapToCreatedError(
        new Error("Sprites didn't return the new token"),
      );
      throw lostToken(error.message, params.Ttl, error);
    }
    return {
      TokenId: token.id,
      ExpiresAt: Number.isNaN(Date.parse(token.expires_at ?? ""))
        ? new Date(sentAt + params.Ttl * 1000).toISOString()
        : token.expires_at!,
      Value: token.token,
    };
  },

  // The read makes no call. A token that is due for renewal reads as one with
  // only the seconds that it has left, which makes deploy replace it.
  read: async (key, _context, params) => {
    if (!params) return key;
    const left = Math.floor((Date.parse(key.ExpiresAt) - Date.now()) / 1000);
    return {
      ...key,
      // Deploy ignores a value that the schema doesn't allow, such as 0.
      Ttl: left * 3 > params.Ttl ? params.Ttl : Math.max(left, 1),
    };
  },

  delete: async ({ TokenId, ExpiresAt }) => {
    // An expired token needs no call. Sprites accepted one in the live test, but
    // doesn't document that, and a refusal would fail every deploy. The hour
    // allows for clocks that differ.
    if (Date.parse(ExpiresAt) + 3_600_000 < Date.now()) return;
    try {
      await tokens.deleteToken({
        token_id: TokenId,
      });
    } catch (error) {
      // Sprites answers 204 for a token that is expired or already revoked, and
      // 404 only if it doesn't know the root token. Revoking a root token also
      // revokes the tokens made with it. But Sprites might answer the same for a
      // root token of another organization, which the docs page warns about.
      if (errorMetadata(error)?.status === 404) return;
      throw mapToStandardError(error, {
        known: matchError(error, tokens.deleteToken),
      });
    }
  },

  // Deploy would revoke the working token before it makes the new one.
  rejectChange: (_previous, _desired, { requested }) =>
    requested
      ? "`--replace` revokes this token before there is a new one. Change its Description instead. Deploy then makes the new token first."
      : undefined,
});

export type ScopedTokenInstance = InstanceType<typeof ScopedToken>;

const createRequest = (params: ScopedTokenParams): CreateTokenInput => ({
  description: params.Description,
  ttl: params.Ttl,
  sprites: params.Sprites,
  name_prefix: params.NamePrefix,
  max_sprites: params.MaxSprites,
  labels: params.Labels,
  services: params.Services,
});

function lostToken(message: string, ttl: number, cause: unknown) {
  return new ResourceCreationUnknownError(
    `${message.replace(/\.$/, "")}. If Sprites created the token, its value is lost, and it can't be listed. It expires after ${ttl} seconds. The next deploy creates another one.`,
    { cause },
  );
}
