# AWS CodeArtifact

CodeArtifact stores packages for npm, PyPI, Maven and other package managers. These resources manage the repositories and package groups of a CodeArtifact domain that already exists.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CodeArtifactRepository`](#repository) | A repository of packages | **Untested** |
| [`CodeArtifactPackageGroup`](#package-group) | A group of packages whose names match a pattern | **Untested** |

CodeArtifact is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codeartifact")
```

Import the classes from the path of the service, `@notation/aws/resources/codeartifact`.

Notation doesn't manage domains. Create the domain outside Notation. `DomainOwner` is the ID of the AWS account that owns it, and is always required.

`Tags` is an object, such as `{ team: "web" }`. Deploy removes a tag that isn't in your code.

## Repository

```ts [infra/packages.ts]
import { CodeArtifactRepository } from "@notation/aws/resources/codeartifact";

export const shared = new CodeArtifactRepository("packages:shared", {
  config: {
    DomainOwner: "123456789012",
    DomainName: "example",
    RepositoryName: "shared",
    Description: "Packages that all teams use",
  },
});

export const web = new CodeArtifactRepository("packages:web", {
  config: {
    DomainOwner: "123456789012",
    DomainName: "example",
    RepositoryName: "web",
    Description: "Packages of the web team",
    Upstreams: [{ repositoryName: shared.outputRef("RepositoryName") }],
  },
});
```

**A delete permanently deletes all packages in the repository.** A new repository with the same name starts empty.

If a package isn't in the repository, CodeArtifact looks in the repositories of `Upstreams`, in their order. They must be in the same domain, and there can be 10. You can change `Description`, `Upstreams` and `Tags`. The other parameters can't change.

Notation doesn't manage the repository's external connections, such as the one to the public npm registry, or its permissions policy.

## Package group

```ts [infra/packages.ts]
import { CodeArtifactPackageGroup } from "@notation/aws/resources/codeartifact";

export const ownPackages = new CodeArtifactPackageGroup("packages:own", {
  config: {
    DomainOwner: "123456789012",
    DomainName: "example",
    Pattern: "/npm/example/*",
    ContactInfo: "web@example.com",
    Description: "Packages with the scope @example",
  },
});
```

**This resource doesn't manage the origin controls of the group**, which decide where new package versions can come from. A new group inherits them from its parent group. Change them in the AWS console or with the AWS CLI. Deploy doesn't show or change them.

`Pattern` can't change. CodeArtifact creates the group `/*` itself, so deploy refuses to create it. A delete keeps the packages, but they then follow the controls of the parent group.

## Permissions

Deploy needs these permissions of `codeartifact`:

| Resource | Permissions |
| :--- | :--- |
| Repository | `CreateRepository`, `DescribeRepository`, `UpdateRepository`, `DeleteRepository`, and `AssociateWithDownstreamRepository` for each upstream repository |
| Package group | `CreatePackageGroup`, `DescribePackageGroup`, `UpdatePackageGroup` and `DeletePackageGroup` |
| Both | `ListTagsForResource`, `TagResource` and `UntagResource` |
