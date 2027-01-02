# IAM Access Analyzer

An analyzer of IAM Access Analyzer reports resources that others can reach, such as a bucket that another account can read. Each report is a finding. An archive rule hides the findings that you expect.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`AccessAnalyzerArchiveRule`](#archive-rule) | Which new findings are archived | **Untested** |

IAM Access Analyzer is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-accessanalyzer")
```

## Archive rule

Notation has no resource for the analyzer, so create it outside Notation. This rule archives findings about access from one partner account:

```ts [infra/findings.ts]
import { AccessAnalyzerArchiveRule } from "@notation/aws/resources/accessanalyzer";

export const partner = new AccessAnalyzerArchiveRule("findings:partner", {
  config: {
    AnalyzerName: "account-analyzer",
    RuleName: "partner",
    Filter: { "principal.AWS": { eq: ["123456789012"] } },
  },
});
```

**A broad filter can hide access that you don't expect.** A finding is archived only if it matches every key of `Filter`. Each key takes `eq`, `neq` or `contains` with up to 20 values, or `exists`. The keys that you can use depend on the type of the analyzer.

The rule applies to new findings. It doesn't archive the findings that already exist, also after a change of `Filter`.

Only `Filter` can change. Deploy fails if the analyzer already has a rule with this name.

Deploy needs the permissions `CreateArchiveRule`, `GetArchiveRule`, `UpdateArchiveRule` and `DeleteArchiveRule` of `access-analyzer`.
