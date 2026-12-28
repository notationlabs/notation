import * as v from "valibot";
import { credentialSourceResource } from "@notation/resource";
import { loadLocalValue, localRevision, type Missing } from "./local-value";
import { trackValidator, type Track } from "../../track";

export type EnvSchema = {
  Params: { key: string; track?: Track; version?: string };
  Value: string;
};

const read = (key: string) => async () => process.env[key];

const missing = (key: string): Missing => ({
  unset: `${key} is not set`,
  empty: `${key} is empty`,
});

/**
 * The value of an environment variable. Without `track` or `version`, it has a new
 * revision on every deploy, so every resource that takes it is written.
 */
export const Env = credentialSourceResource<EnvSchema>({
  type: "std/sources/Env",
  provider: "@notation/std/resources",
  deletes: false,
})
  .defineSchema({
    /** The name of the environment variable. */
    key: { propertyType: "param", presence: "required", value: v.string() },
    version: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.string(),
        v.nonEmpty(),
        v.check((value) => !!value.trim()),
      ),
    },
    /**
     * Makes `revision` a hash of the value, so that a resource that takes
     * the value is written only when it changes. `"scrypt"` is for generated
     * values only. `"hmac"` needs `NOTATION_TRACK_KEY`.
     */
    track: {
      propertyType: "param",
      presence: "optional",
      value: trackValidator,
    },
    revision: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
    value: { propertyType: "credential", value: v.string() },
  } as const)
  .defineOperations({
    read: async (params, context) => {
      if (params.version !== undefined) {
        if (params.track) {
          throw new Error("Choose either version or track for Env");
        }

        return { revision: params.version };
      }

      return {
        revision: await localRevision(
          params.track,
          read(params.key),
          missing(params.key),
          context,
        ),
      };
    },
    loadCredential: async (state, context) =>
      loadLocalValue(
        state.track,
        read(state.key),
        missing(state.key),
        state.revision,
        context,
      ),
  });

export type EnvInstance = InstanceType<typeof Env>;
