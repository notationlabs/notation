import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { workers } from "src/api/workers";
import type { WorkerScriptInstance } from "./worker-script";

export type WorkerSubdomainSchema = {
  Key: { AccountId: string; ScriptName: string };
  CreateParams: { AccountId: string; ScriptName: string };
  UpdateParams: {};
  ReadResult: { Url: string };
};

export type WorkerSubdomainDependencies = {
  script: WorkerScriptInstance;
};

const workerSubdomain = resource<WorkerSubdomainSchema>({
  type: "cloudflare/workers/WorkerSubdomain",
  provider: "@notation/cloudflare/resources",
  // Cloudflare can report the subdomain as off for a while after the create
  // turns it on.
  readLagsCreate: true,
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

/**
 * Returns the account's workers.dev subdomain. Not yet backed by a
 * blueprint: Cloudflare answers with code 10007 for an account that has no
 * workers.dev subdomain.
 */
async function accountSubdomain(account: string): Promise<string> {
  try {
    const { subdomain } = await workers.getAccountSubdomain({
      account_id: account,
    });
    return subdomain;
  } catch (error) {
    if (errorMetadata(error)?.code === "10007") {
      throw new Error(
        `The account ${account} has no workers.dev subdomain. Set one up at https://dash.cloudflare.com/${account}/workers/onboarding, then deploy again.`,
        { cause: error },
      );
    }
    throw mapToStandardError(error);
  }
}

/**
 * Serves a Worker at `https://<script>.<account subdomain>.workers.dev`, with
 * preview URLs. The account needs a workers.dev subdomain.
 *
 * Follows the blueprint `cloudflare/workers/worker` at version 1.3.0.
 */
export const WorkerSubdomain = workerSubdomainSchema
  .defineOperations({
    // Turning the subdomain on is idempotent, so a failed create is safe to
    // retry. Preview URLs are turned on too, as the legacy subdomain call did.
    create: async (params) => {
      try {
        await workers.editWorker({
          ...workerRequest(params),
          subdomain: { enabled: true, previews_enabled: true },
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async (key) => {
      let enabled = false;
      try {
        const worker = await workers.getWorker(workerRequest(key));
        enabled = worker.subdomain.enabled;
      } catch (error) {
        const known = matchError(error, workers.getWorker);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      if (!enabled) {
        throw new ResourceNotFoundError(
          "The Worker is not served on workers.dev",
        );
      }
      const subdomain = await accountSubdomain(key.AccountId);
      return {
        ...key,
        Url: `https://${key.ScriptName}.${subdomain}.workers.dev`,
      };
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
    AccountId: deps.script.output.AccountId,
    ScriptName: deps.script.output.ScriptName,
  }));

export type WorkerSubdomainInstance = InstanceType<typeof WorkerSubdomain>;
