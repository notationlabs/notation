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
        // Factory loses the final reply of a run that waits for background work, such as a background subagent.
        CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
        // An end-to-end test can take longer than the default limit of 10 minutes for a command.
        BASH_MAX_TIMEOUT_MS: "3600000",
      },
      permissions: { deny: ["Monitor", "ScheduleWakeup", "CronCreate"] },
    },
  });

// The agents don't get a Cloudflare token. The hub's proxy adds it to their calls, as cloudflare-proxy.mjs explains.
const secrets = ["CLOUDFLARE_ACCOUNT_ID"];

// While this is true, new issues don't start jobs, and the hub stops the jobs that are queued or running. To start a stopped
// job again, set this to false and then apply the label to its issue again.
const paused = false;

if (!paused) {
  new Job("resource", {
    // The issue form in .github/ISSUE_TEMPLATE/new-resource.yml adds the label. The repository is public, so only
    // djgrant's account can start a job. The ID stays the same if the login changes.
    event: issues.issue({
      labels: ["new resource"],
      from: github.user(1670902),
    }),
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
}
