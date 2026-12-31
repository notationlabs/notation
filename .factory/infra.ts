import { Container, Job } from "@notation/factory";
import * as claude from "@notation/factory-claude";
import * as github from "@notation/factory-github";
import { reviewedPullRequest } from "@notation/factory/workflows";

const issues = github.Connection.get("gh").channel({ id: "issues" });

const dev = new Container("dev", {
  image: "./Dockerfile",
  instanceType: "standard-4",
  runTimeout: "6h",
  runtimes: [claude.runtime],
});

const agent = (id: string) =>
  new claude.Agent(id, {
    model: "claude-opus-5-6",
    effort: "high",
    systemPrompt: `./prompts/${id}.md`,
    settings: {
      env: {
        // An end-to-end test, or a live check of a provider's behaviour, can take longer than the default limits. Claude Code
        // stops a background command after 10 minutes, unless the agent gives it a longer timeout.
        BASH_DEFAULT_TIMEOUT_MS: "2700000",
        BASH_MAX_TIMEOUT_MS: "3600000",
      },
      permissions: { deny: ["Monitor", "ScheduleWakeup", "CronCreate"] },
    },
  });

// The agents don't get a Cloudflare token. The hub's proxy adds it to their calls, as cloudflare-proxy.mjs explains. For
// AWS, they get credentials that last an hour, through aws-config.
const secrets = ["CLOUDFLARE_ACCOUNT_ID", "NOTATION_E2E_CLOUDFLARE_ZONE_ID"];

// The repository is public, so only djgrant's account can start, pause or resume a job. The ID stays the same if the login
// changes.
const from = github.user(1670902);

const builder = agent("resource-builder");
const reviewer = agent("resource-reviewer");

/** Declares a job that starts when an issue gets the label. The forms in .github/ISSUE_TEMPLATE add the labels. */
const resourceJob = (id: string, label: string) =>
  new Job(id, {
    event: issues.issue({ labels: [label], from }),
    pause: issues.issue({ actions: ["labeled"], labels: ["paused"], from }),
    resume: issues.issue({ actions: ["unlabeled"], labels: ["paused"], from }),
    container: dev,
    secrets,
    issueRepos: ["notationlabs/blueprints"],
    run: reviewedPullRequest({
      // The builds share the rate limit of Cloudflare's API. Each run of the end-to-end tests has its own prefix for names.
      maxParallel: 2,
      requiredChecks: ["integration-tests"],
      // After the merge, the hub creates an issue from the builder's notes. The agents get no GitHub token.
      followUp: {
        repo: "notationlabs/blueprints",
        title: "Missing facts",
        notes:
          "The facts about Cloudflare or AWS that you or your subagents found and that the blueprint lacks or has wrong. Name the blueprint and its version. Give each fact with its call, its conditions, the response and the result of the attempt to disprove it. Include the facts that the resource doesn't need. Add the code of the tests that prove them, because your clone of the blueprints repository is deleted. Use lists, because tables show as plain text.",
      },
      workflow: (node) => {
        const build = node("build", {
          agent: builder,
          secrets,
        });
        return node("review", [build], {
          agent: reviewer,
          check: 'node "$FACTORY_BASE_DIR/.factory/e2e.mjs"',
          secrets,
        });
      },
    }),
  });

resourceJob("resource", "new resource");
// The jobs share the limit of `maxParallel`, because both use the same workflow.
resourceJob("resource-update", "update resource");
resourceJob("bug", "fix bug");
