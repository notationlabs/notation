import { statelessRun, type ReconcilerEvent } from "@notation/reconciler";
import type { BaseResource, NameScope } from "@notation/resource";
import { scrubSecretValues } from "@notation/utils";
import { expectProjectAwsAccount } from "../provisioner/resource-registry";
import { serveRequests, writeNotice, type Channel } from "./line-protocol";

type Request<Manifest> =
  | {
      op: "prepare";
      manifest: Manifest;
      /** The account of the login that Blood checked, if the app uses AWS. */
      awsAccount?: string;
    }
  | { op: "apply"; id: string };

/** Keeps driver instances alive while Blood steps through the deployment. */
export async function serveStateless<Manifest>(
  channel: Channel,
  load: (manifest: Manifest) => Promise<{
    scope: NameScope;
    resources: BaseResource[];
    nativeSources?: Set<string>;
  }>,
) {
  const events: ReconcilerEvent[] = [];
  let work: { id: string; apply(): Promise<void> }[] | undefined;
  let index = 0;
  let failed = false;
  await serveRequests<Request<Manifest>>(channel, async (request, ask) => {
    if (failed) throw new Error("This stateless deployment has stopped");
    try {
      if (request.op === "prepare" && !work) {
        const { scope, resources, nativeSources } = await load(
          request.manifest,
        );
        if (request.awsAccount) {
          await expectProjectAwsAccount(request.awsAccount);
        }
        const native = nativeSources && { ids: nativeSources, ask };
        work = await statelessRun(scope, native).steps(resources, (event) => {
          if (event.event === "reconciler.source.notice") {
            writeNotice(channel.write, event);
          } else {
            events.push(event);
          }
        });
        return { order: work.map(({ id }) => id), events: events.splice(0) };
      }
      const step = work?.[index];
      if (!step || request.op !== "apply" || step.id !== request.id) {
        throw new Error("Unexpected step in a stateless deployment");
      }
      await step.apply();
      index++;
      return { events: events.splice(0) };
    } catch (error) {
      failed = true;
      const message = error instanceof Error ? error.message : String(error);
      return { failure: scrubSecretValues(message), events: events.splice(0) };
    }
  });
}
