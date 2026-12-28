import * as v from "valibot";
import { Workers } from "@notation/blueprints-cloudflare/workers";
import { values } from "@notation/blueprints-cloudflare/workers/version";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Workers. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says
 * which token deploy needs.
 */
export const workers = new Workers({ token: apiToken });

export const bindingSchema = v.variant("type", [
  v.object({
    type: v.literal("version_metadata"),
    name: v.string(),
  }),
  v.object({
    type: v.literal("plain_text"),
    name: v.string(),
    text: v.string(),
  }),
  v.object({
    type: v.literal("durable_object_namespace"),
    name: v.string(),
    class_name: v.string(),
    /** The Worker that hosts the namespace, if it is another Worker. */
    script_name: v.optional(v.string()),
  }),
  v.object({
    type: v.literal("service"),
    name: v.string(),
    service: v.string(),
  }),
  v.object({
    type: v.literal("secrets_store_secret"),
    name: v.string(),
    store_id: v.string(),
    secret_name: v.string(),
  }),
  v.object({
    type: v.literal("kv_namespace"),
    name: v.string(),
    namespace_id: v.string(),
  }),
  v.object({
    type: v.literal("r2_bucket"),
    name: v.string(),
    bucket_name: v.string(),
    /** Left out for a bucket in the default jurisdiction. */
    jurisdiction: v.optional(v.picklist(values["bindings[].jurisdiction"])),
  }),
  v.object({
    type: v.literal("d1"),
    name: v.string(),
    database_id: v.string(),
  }),
  v.object({
    type: v.literal("queue"),
    name: v.string(),
    queue_name: v.string(),
  }),
  v.object({
    type: v.literal("vectorize"),
    name: v.string(),
    index_name: v.string(),
  }),
  v.object({
    type: v.literal("artifacts"),
    name: v.string(),
    namespace: v.string(),
  }),
  v.object({
    type: v.literal("workflow"),
    name: v.string(),
    /** Cloudflare accepts the name of a workflow that doesn't exist yet. */
    workflow_name: v.string(),
    class_name: v.string(),
    /** The Worker that runs the workflow, if it is another Worker. */
    script_name: v.optional(v.string()),
  }),
  v.object({
    type: v.literal("json"),
    name: v.string(),
    json: v.any(),
  }),
  v.object({
    type: v.literal("worker_loader"),
    name: v.string(),
  }),
]);

/**
 * A binding that can be kept in params and state. It never holds a secret
 * value.
 */
export type ScriptBinding = v.InferOutput<typeof bindingSchema>;

export type DurableObjectExport =
  | { type: "durable-object"; storage: "sqlite" }
  | { type: "durable-object"; state: "deleted" }
  | { type: "durable-object"; state: "renamed"; renamed_to: string }
  | {
      type: "durable-object";
      storage: "sqlite";
      state: "expecting-transfer";
      /** The Worker that hosts the namespace now. */
      transfer_from: string;
    }
  | { type: "durable-object"; state: "transferred"; transferred_to: string };

/** A Worker that receives the tail events of another Worker. */
export type TailConsumer = { service: string };
