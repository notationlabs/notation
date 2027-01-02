import { Container, Job } from "@notation/factory";
import * as claude from "@notation/factory-claude";
import * as github from "@notation/factory-github";
import resourceWorkflow, { secrets } from "./workflow.ts";

const issues = github.Connection.get("gh").channel({ id: "issues" });

const dev = new Container("dev", {
  image: "./Dockerfile",
  instanceType: "standard-4",
  runTimeout: "6h",
  // An agent has no output while it waits for a command, and its longest command can take an hour.
  idleTimeout: "65m",
  runtimes: [claude.runtime],
});

// For reviews and live tests. Neither compiles Blood. workflow.ts refers to it by its ID.
new Container("review", {
  image: "./Dockerfile",
  instanceType: "standard-3",
  runTimeout: "2h",
  idleTimeout: "65m",
  runtimes: [claude.runtime],
});

type Options = { prompt?: string; model?: string; effort?: "medium" | "high" };

const agent = (id: string, { prompt = id, model = "claude-opus-5-6", effort = "high" }: Options = {}) =>
  new claude.Agent(id, {
    model,
    effort,
    systemPrompt: `./prompts/${prompt}.md`,
    settings: {
      env: {
        // An end-to-end test can take longer than the default limits. Claude Code
        // stops a background command after 10 minutes, unless the agent gives it a longer timeout.
        BASH_DEFAULT_TIMEOUT_MS: "2700000",
        BASH_MAX_TIMEOUT_MS: "3600000",
      },
      permissions: { deny: ["Monitor", "ScheduleWakeup", "CronCreate"] },
    },
  });

// The repository is public, so only djgrant's account can start, pause, resume or stop a job. The ID stays the same if
// the login changes.
const from = github.user(1670902);

agent("resource-builder");
// An issue can ask for one of these, as workflow.ts explains.
agent("resource-builder-sonnet", { prompt: "resource-builder", model: "claude-sonnet-5-6" });
agent("resource-builder-medium", { prompt: "resource-builder", effort: "medium" });
agent("resource-reviewer");

/** Declares a job that starts when an issue gets the label. The forms in .github/ISSUE_TEMPLATE add the labels. */
const resourceJob = (id: string, label: string) =>
  new Job(id, {
    event: issues.issue({ labels: [label], from }),
    pause: issues.issue({ actions: ["labeled"], labels: ["paused"], from }),
    resume: issues.issue({ actions: ["unlabeled"], labels: ["paused"], from }),
    stop: issues.issue({ actions: ["labeled"], labels: ["stop"], from }),
    container: dev,
    secrets,
    issueRepos: ["notationlabs/blueprints"],
    durable: resourceWorkflow,
  });

resourceJob("resource", "new resource");
// The jobs share the limits in workflow.ts, because their locks have the same names.
resourceJob("resource-update", "update resource");
resourceJob("bug", "fix bug");
