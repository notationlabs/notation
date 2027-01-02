---
"@notation/aws": minor
---

Add CloudFront distributions, ACM certificates and AWS WAF web ACLs. None has a Blood version.

- `ACMCertificate` requests a public certificate with DNS validation, or one of a private CA. Import it from `@notation/aws/resources/acm`.
- `CloudFrontDistribution` is **Untested**. The value of a custom origin header must be a credential. Import it from `@notation/aws/resources/cloudfront`.
- `WAFV2WebACL` and `WAFV2WebACLAssociation` are **Untested**. Import them from `@notation/aws/resources/wafv2`.

Deploy refuses to replace any of them.
