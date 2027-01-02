---
"@notation/aws": minor
---

Add OpenSearch domains and the policies of OpenSearch Serverless to the optional AWS services:

- `OpenSearchDomain`, `OpenSearchVpcEndpoint` and `OpenSearchPackageAssociation` from `@notation/aws/resources/opensearch`
- `OpenSearchServerlessAccessPolicy`, `OpenSearchServerlessSecurityPolicy` and `OpenSearchServerlessLifecyclePolicy` from `@notation/aws/resources/opensearchserverless`

Deploy never takes over an existing one, and refuses changes to a domain that could lose data. It takes the master password of a domain only from a credential source, so that the password doesn't get into the state. All of them are **Untested**, and deploy refuses to replace them. They have no Blood version.
