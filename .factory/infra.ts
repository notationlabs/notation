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
        // An end-to-end test, or a live check of Cloudflare's behaviour, can take longer than the default limits. Claude Code
        // stops a background command after 10 minutes, unless the agent gives it a longer timeout.
        BASH_DEFAULT_TIMEOUT_MS: "2700000",
        BASH_MAX_TIMEOUT_MS: "3600000",
      },
      permissions: { deny: ["Monitor", "ScheduleWakeup", "CronCreate"] },
    },
  });

// The agents don't get a Cloudflare token. The hub's proxy adds it to their calls, as cloudflare-proxy.mjs explains.
const secrets = ["CLOUDFLARE_ACCOUNT_ID"];

// The repository is public, so only djgrant's account can start, pause or resume a job. The ID stays the same if the login
// changes.
const from = github.user(1670902);

new Job("resource", {
  // The issue form in .github/ISSUE_TEMPLATE/new-resource.yml adds the label.
  event: issues.issue({ labels: ["new resource"], from }),
  pause: issues.issue({ actions: ["labeled"], labels: ["paused"], from }),
  resume: issues.issue({ actions: ["unlabeled"], labels: ["paused"], from }),
  container: dev,
  secrets,
  run: reviewedPullRequest({
    // The builds share the rate limit of Cloudflare's API. Each run of the end-to-end tests has its own prefix for names.
    maxParallel: 2,
    requiredChecks: ["integration-tests"],
    workflow: (node) => {
      const build = node("build", {
        agent: agent("resource-builder"),
        secrets,
      });
      return node("review", [build], {
        agent: agent("resource-reviewer"),
        check: 'node "$FACTORY_BASE_DIR/.factory/e2e.mjs"',
        secrets,
      });
    },
  }),
});
