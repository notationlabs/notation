---
"@notation/aws": minor
---

Add the optional service Amazon ECR, with the package `@notation/blueprints-aws-ecr`. Import `ECRRepository`, `ECRLifecyclePolicy` and `ECRRepositoryPolicy` from `@notation/aws/resources/ecr`. Deploy never deletes the images in a repository itself, and refuses a repository or a policy that already exists. The resources have no Blood version.
