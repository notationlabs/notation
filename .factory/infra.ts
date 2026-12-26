import { Container, Job } from "@notation/factory";
import * as claude from "@notation/factory-claude";
import * as github from "@notation/factory-github";

const issues = github.Connection.get("gh").channel({ id: "issues" });

const dev = new Container("dev", {
  image: "./Dockerfile",
  instanceType: "standard-4",
  runTimeout: "4h",
  runtimes: [claude.runtime],
});

const agent = (id: string) =>
  new claude.Agent(id, {
    model: "claude-opus-5-6",
    effort: "medium",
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

const cloudflare = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"];

new Job("resource", {
  // The issue form in .github/ISSUE_TEMPLATE/new-resource.yml adds the label. The repository is public, so only
  // djgrant's account can start a job. The ID stays the same if the login changes.
  event: issues.issue({ labels: ["new resource"], from: github.user(1670902) }),
  container: dev,
  requiredChecks: ["integration-tests"],
  workflow: (node) => {
    const implement = node("implement", {
      agent: agent("builder"),
      secrets: cloudflare,
    });
    const review = node("review", [implement], { agent: agent("reviewer") });
    const e2e = node("e2e", [implement], {
      agent: agent("tester"),
      check: 'node "$FACTORY_BASE_DIR/.factory/e2e.mjs"',
      secrets: cloudflare,
    });
    const docs = node("docs", [implement], { agent: agent("docs-reviewer") });
    return node("sign-off", [review, e2e, docs], { agent: agent("lead") });
  },
});
