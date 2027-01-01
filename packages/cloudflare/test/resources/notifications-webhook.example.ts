import { setTimeout as sleep } from "node:timers/promises";
import { WorkerSubdomain } from "src/resources/workers";
import { subdomainOutput } from "src/resources/workers/worker-subdomain";
import { example as subdomainExample } from "./worker-subdomain.example";

/** Waits until the URL of a new Worker answers ten requests in a row. */
async function waitForUrl(url: string) {
  const deadline = Date.now() + 90_000;
  for (let answers = 0; answers < 10; await sleep(1_000)) {
    const ok = await fetch(url, { method: "POST" }).then(
      (response) => response.ok,
      () => false,
    );
    answers = ok ? answers + 1 : 0;
    if (Date.now() > deadline) throw new Error(`${url} doesn't answer`);
  }
}

// The webhook's URL is a Worker that answers every request with "ok".
export const example = (prefix: string) => {
  const { dependencies, config: subdomain } = subdomainExample(prefix);
  const receiver = new WorkerSubdomain("receiver", {
    dependencies,
    config: subdomain,
  });
  // Cloudflare sends a test request to the URL when it creates a webhook, and
  // refuses the webhook if the request fails. A new Worker answers with a 404
  // for a few seconds.
  const create = receiver.create.bind(receiver);
  receiver.create = async (params, context) => {
    await create(params, context);
    await waitForUrl((await subdomainOutput(params)).Url);
  };
  const config = {
    WebhookName: prefix,
    Url: receiver.outputRef("Url"),
    Headers: [
      { name: "X-Stage", value: "created" },
      { name: "Authorization", value: `Bearer ${prefix}`, secret: true },
    ],
  };
  const changed = {
    ...config,
    WebhookName: `${prefix}-changed`,
    Headers: [{ name: "X-Stage", value: "changed" }],
  };
  return {
    dependencies: { receiver },
    config,
    changed,
    // The shared test doesn't write a param with a sensitive part as drift.
    drift: { ...changed, WebhookName: `${prefix}-drifted` },
  };
};
