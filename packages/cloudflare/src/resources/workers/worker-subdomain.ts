// Checking level: standard
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { workers } from "src/api/workers";
import { assertWorkerId } from "src/id";
import type { WorkerScriptInstance } from "./worker-script";
import { WORKER_READ_LAG_SECONDS } from "./worker-script.shared";

export type WorkerSubdomainSchema = {
  Key: { AccountId: string; ScriptName: string };
  CreateParams: {
    AccountId: string;
    ScriptName: string;
    PreviewsEnabled?: boolean;
  };
  UpdateParams: { PreviewsEnabled?: boolean };
  ReadResult: { Url: string };
};

export type WorkerSubdomainDependencies = {
  script: WorkerScriptInstance;
};

const workerSubdomain = resource<WorkerSubdomainSchema>({
  type: "cloudflare/workers/WorkerSubdomain",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Cloudflare can report the subdomain as off for a while after the create
  // turns it on.
  readLagsCreate: true,
  readLag: WORKER_READ_LAG_SECONDS,
});

const workerSubdomainSchema = workerSubdomain.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  ScriptName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  PreviewsEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  Url: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

type WorkerSubdomainKey = WorkerSubdomainSchema["Key"];

const workerRequest = (key: WorkerSubdomainKey) => ({
  account_id: key.AccountId,
  worker_id: key.ScriptName,
});

/** Returns the account's workers.dev subdomain. */
async function accountSubdomain(account: string): Promise<string> {
  try {
    const { subdomain } = await workers.getAccountSubdomain({
      account_id: account,
    });
    return subdomain;
  } catch (error) {
    throw mapToStandardError(error);
  }
}

export async function enableSubdomain(
  params: WorkerSubdomainKey,
  previews: boolean,
) {
  try {
    await workers.editWorker({
      ...workerRequest(params),
      subdomain: { enabled: true, previews_enabled: previews },
    });
  } catch (error) {
    throw mapToStandardCreateError(error);
  }
}

export async function readSubdomain(key: WorkerSubdomainKey) {
  try {
    const worker = await workers.getWorker(workerRequest(key));
    return worker.subdomain;
  } catch (error) {
    const known = matchError(error, workers.getWorker);

    if (known?.kind !== "not found") {
      throw mapToStandardError(error, { known });
    }
  }
}

export async function subdomainOutput(key: WorkerSubdomainKey) {
  const subdomain = await accountSubdomain(key.AccountId);
  assertWorkerId("workers.dev subdomain", subdomain);
  return { ...key, Url: `https://${key.ScriptName}.${subdomain}.workers.dev` };
}

/**
 * Serves a Worker at `https://<script>.<account subdomain>.workers.dev`, with
 * preview URLs. The account needs a workers.dev subdomain.
 *
 * Follows the blueprint `cloudflare/workers/worker` at version 1.11.0.
 */
export const WorkerSubdomain = workerSubdomainSchema
  .defineOperations({
    publicUrls: ({ output }) => (output.Url ? [output.Url] : []),
    create: (params) => enableSubdomain(params, params.PreviewsEnabled ?? true),
    update: (key, _patch, params) =>
      enableSubdomain(key, params.PreviewsEnabled ?? true),
    read: async (key, _context, params) => {
      const route = await readSubdomain(key);

      if (!route?.enabled) {
        throw new ResourceNotFoundError(
          "The Worker is not served on workers.dev",
        );
      }

      const output = await subdomainOutput(key);
      return params?.PreviewsEnabled === undefined
        ? output
        : { ...output, PreviewsEnabled: route.previews_enabled };
    },

    // Leaves preview URLs as they are.
    delete: async (key) => {
      try {
        await workers.editWorker({
          ...workerRequest(key),
          subdomain: { enabled: false },
        });
      } catch (error) {
        const known = matchError(error, workers.editWorker);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<WorkerSubdomainDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.script.outputRef("AccountId"),
    ScriptName: deps.script.outputRef("ScriptName"),
  }));

export type WorkerSubdomainInstance = InstanceType<typeof WorkerSubdomain>;
