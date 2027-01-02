# AWS CodeCommit

CodeCommit hosts Git repositories. This resource creates a branch in a repository that already exists.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CodeCommitBranch`](#branch) | A branch of a repository | **Untested** |

CodeCommit is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codecommit")
```

Import the class from the path of the service, `@notation/aws/resources/codecommit`.

## Branch

```ts [infra/repository.ts]
import { CodeCommitBranch } from "@notation/aws/resources/codecommit";

export const release = new CodeCommitBranch("repository:release", {
  config: {
    RepositoryName: "shop",
    BranchName: "release",
    CommitId: "4c925148a4a1a3d4a1ee8cf6a4d1f0a4b0c3b9de",
  },
});
```

All three parameters are required. `CommitId` is the full ID of the commit that the branch starts at, which must already be in the repository.

**Deploy never moves the branch.** You can push to it as usual, and deploy ignores the new commits. Deploy refuses a change of any parameter.

**A delete also affects commits that were pushed later.** It removes only the branch, but you then need the full ID of a commit to find it, unless another branch has it too. CodeCommit refuses to delete the default branch, so make another branch the default first.

If someone deletes the branch outside Notation, the next deploy creates it again at `CommitId`.

Deploy needs the permissions `CreateBranch`, `GetBranch` and `DeleteBranch` of `codecommit`.
