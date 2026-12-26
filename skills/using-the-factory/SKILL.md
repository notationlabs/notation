---
name: using-the-factory
description: Have agents in containers build a new Cloudflare resource from a blueprint and merge it, by creating a GitHub issue. Use when asked to build a resource in the factory, or to follow up on a factory issue.
---

The factory runs a job for each GitHub issue with the label `new resource`. An agent builds the resource, and others review the code, the docs and the end-to-end tests, which run against Cloudflare. When they and CI approve the same commit, the hub merges it. `.factory/infra.ts` declares the job, and only the `djgrant` account can start it.

## Create the issue

Check first that codegen accepts the blueprint. `packages/codegen/test/installed.test.ts` lists the blueprints that it refuses. The job has no AWS credentials, Docker or test domain, so it can't build a resource that needs them.

```sh
gh issue create -R notationlabs/notation \
  --label "new resource" \
  --title "New resource: cloudflare/workflows/script-triggers" \
  --body "Blueprint: cloudflare/workflows/script-triggers"
```

The issue form "New resource" on GitHub does the same. You can create several issues, and their jobs run one after another.

## Follow the job

The job doesn't read comments, and it uses the issue's text from when it started. It opens a pull request after the first build, and comments there after each round of reviews. When it merges the pull request or stops, it comments on the issue.

If it stopped, fix the cause that the comment gives. Edit the issue if the agents need to know more. Then close the old pull request, and remove the label and add it again. That starts a new job from the beginning:

```sh
gh issue edit <number> -R notationlabs/notation --remove-label "new resource"
gh issue edit <number> -R notationlabs/notation --add-label "new resource"
```

If the blueprint lacked a fact, the pull request's description has it. Record it in the blueprints repository, following its proving-a-behaviour skill.
