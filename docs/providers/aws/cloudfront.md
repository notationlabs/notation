# AWS CloudFront

A CloudFront distribution serves your site from AWS's edge locations. It refers by ID to smaller resources that decide what it caches, what it sends to the origin and how it signs its requests.

| Class                                                                      | Manages                                                               | Status       |
| :------------------------------------------------------------------------- | :-------------------------------------------------------------------- | :----------- |
| [`CloudFrontDistribution`](#distribution)                                  | The origins, cache behaviors, domain names and certificate of a site  | **Untested** |
| [`CloudFrontCachePolicy`](#cache-policy)                                   | The cache key, and how long objects stay in the cache                 | Tested       |
| [`CloudFrontOriginRequestPolicy`](#origin-request-policy)                  | The headers, cookies and query strings that go to the origin          | Tested       |
| [`CloudFrontOriginAccessControl`](#origin-access-control)                  | How CloudFront signs its requests to an origin, such as an S3 bucket  | Tested       |
| [`CloudFrontPublicKey`](#public-key)                                       | A public key that checks signed URLs and cookies                      | Tested       |
| [`CloudFrontKeyGroup`](#key-group)                                         | The public keys that signed URLs and cookies are checked with         | Tested       |
| [`CloudFrontMonitoringSubscription`](#monitoring-subscription)             | Additional CloudWatch metrics for a distribution                      | **Untested** |
| [`CloudFrontRealtimeLogConfig`](#real-time-log-configuration)              | Logs of requests that go to a Kinesis data stream                     | **Untested** |
| [`CloudFrontContinuousDeploymentPolicy`](#continuous-deployment-policy)    | The share of traffic that goes to a staging distribution              | **Untested** |
| [`CloudFrontFieldLevelEncryptionProfile`](#field-level-encryption-profile) | The form fields that CloudFront encrypts for the origin               | **Untested** |
| [`CloudFrontResourcePolicy`](#resource-policy)                             | Who can use a VPC origin                                              | **Untested** |
| [`CloudFrontResponseHeadersPolicy`](#response-headers-policy)              | The headers that CloudFront adds to responses or removes              | Tested       |
| [`CloudFrontVpcOrigin`](#vpc-origin)                                       | An origin in a private subnet                                         | **Untested** |
| [`CloudFrontTrustStore`](#trust-store)                                     | The certificate authorities that client certificates are checked with | **Untested** |
| [`CloudFrontConnectionGroup`](#connection-group)                           | How viewers connect to the tenants of a multi-tenant distribution     | **Untested** |
| [`CloudFrontFunction`](#function)                                          | JavaScript that runs at the edge for each request or response         | Tested       |
| [`CloudFrontKeyValueStore`](#key-value-store)                              | A store that CloudFront Functions read                                | Tested       |

> **An Untested resource only follows its blueprint, and no test of Notation runs it against AWS.** Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still update it in place or destroy it.

The tested resources were created, updated, repaired after a change from outside, deleted and created again on AWS. The tests have no distribution, so they don't check that one serves content with these resources.

CloudFront is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cloudfront")
```

Import the classes from the path of the service, `@notation/aws/resources/cloudfront`.

## Changes and deletes

Deploy changes these resources in place, except for the monitoring subscription, the name of a [function](#function), a real-time log configuration, a trust store, a key-value store or a connection group, and [all but the comment of a public key](#public-key). **A change of a policy, a function, a key group or another shared resource applies to every distribution that uses it.**

A distribution has no name. Each name of the other resources must be unique in the account for its kind of resource. Deploy fails if the name already exists, and never takes over a resource that it didn't create.

Deleting one of these resources deletes only settings, except for the [distribution](#change-or-delete-a-distribution) and the [key-value store](#key-value-store). CloudFront refuses to delete a policy, a function, an origin access control, a key group or a real-time log configuration that a distribution uses. Remove it from the distribution first, then deploy again. It also refuses to delete a public key that a key group or a field-level encryption profile uses.

If you ask for a [replacement](../../core/reconciliation.md#replacement) of a key group or one of the tested policies, deploy deletes it first, and the new one gets another `Id`. CloudFront refuses the delete while a distribution uses the resource, so the distribution keeps working and the deploy stops. Deploy never replaces a [key-value store](#key-value-store).

### Lists in another order

CloudFront can return a list in another order than your code. Deploy ignores the order of the headers, cookies and query strings in the two kinds of policies, the keys of a key group, and the fields of a real-time log configuration. It compares other lists in order, such as the field names of an encryption profile. If every deploy shows a change of such a list, write it in the order that CloudFront returned.

`Quantity` must be the number of names in `Items`. A distribution takes plain lists instead, and ignores their order where it has no meaning.

## Distribution

This distribution serves an API from `api.example.com`, and everything below `/assets/` from an S3 bucket. It uses the [cache policy](#cache-policy) `pages` and the [origin access control](#origin-access-control) `assets` from below:

```ts [infra/cdn.ts]
import { CloudFrontDistribution } from "@notation/aws/resources/cloudfront";

export const site = new CloudFrontDistribution("site", {
  config: {
    Enabled: true,
    Comment: "shop",
    Origins: [
      {
        Id: "api", // <- the name that the behaviors use
        DomainName: "api.example.com",
        CustomOriginConfig: {
          HTTPPort: 80,
          HTTPSPort: 443,
          OriginProtocolPolicy: "https-only",
          OriginSslProtocols: ["TLSv1.2"],
        },
      },
      {
        Id: "assets",
        DomainName: "shop-assets.s3.eu-west-2.amazonaws.com",
        S3OriginConfig: {},
        OriginAccessControlId: assets.outputRef("Id"),
      },
    ],
    DefaultCacheBehavior: {
      TargetOriginId: "api",
      ViewerProtocolPolicy: "redirect-to-https",
      CachePolicyId: pages.outputRef("Id"),
    },
    CacheBehaviors: [
      {
        PathPattern: "/assets/*", // <- CloudFront uses the first match
        TargetOriginId: "assets",
        ViewerProtocolPolicy: "redirect-to-https",
        CachePolicyId: pages.outputRef("Id"),
        Compress: true,
      },
    ],
  },
});
```

The output `DomainName` is the address, such as `d111111abcdef8.cloudfront.net`. The other outputs are `Id` and `ARN`. Deploy doesn't wait until all edge locations have a new distribution, which takes some minutes.

The members have the names of CloudFront's API, but lists are plain lists without `Quantity` and `Items`. `CachedMethods` is next to `AllowedMethods`, and not inside it.

### Your own domain name

Your own names need a certificate of AWS Certificate Manager in `us-east-1` that covers them. Add the [certificate](./acm.md#certificate) and the names:

```ts
Aliases: ["www.example.com"],
ViewerCertificate: {
  ACMCertificateArn: certificate.outputRef("CertificateArn"),
  SSLSupportMethod: "sni-only",
  MinimumProtocolVersion: "TLSv1.2_2021",
},
```

If ACM hasn't issued the certificate yet, deploy tries again for about 10 minutes. Then point the DNS record of each name to the output `DomainName`. Create fails if another distribution has one of the names.

A stage has one region for all its AWS resources. If yours isn't `us-east-1`, declare the certificate in another stage and write its ARN in your code.

**`SSLSupportMethod: "vip"` and `"static-ip"` cost several hundred dollars a month.** Use `"sni-only"`.

### Headers with a secret

CloudFront can add a header to its requests, so that an origin can refuse requests that don't come from CloudFront. The value of such a header is a secret, so **Notation takes only a [credential](../../core/secrets.md), and refuses text**. Name the headers by origin in `OriginCustomHeaders`:

```ts [infra/cdn.ts]
import { sources } from "@notation/std/resources";

const originKey = new sources.Env("origin-key", {
  config: { key: "ORIGIN_KEY", track: "scrypt" },
});

// In the config of the distribution:
OriginCustomHeaders: {
  api: { "X-Origin-Verify": originKey.credentials.value }, // <- "api" is the Id of the origin
},
```

State and plans never contain the value. Everyone who can read the distribution in AWS can still see it. Deploy notices if someone removes the header or adds another one, which it shows as `[undeclared]`. It can't notice a value that someone changed in AWS.

No other parameter of a distribution takes a credential, because state keeps the other settings as plain text.

### Change or delete a distribution

Deploy sends all settings on each change, and then waits until every edge location uses them. An origin that the same deploy deletes therefore stays until no edge location needs it. Deploy undoes changes that someone made outside your code to the parameters in the [table](#parameters-of-a-distribution).

Deploy keeps these settings as they are in AWS, because the resource can't manage them: the continuous deployment policy, the anycast IP list, mutual TLS with viewers, the connection function and cache tags. It also keeps a web ACL that someone attached, such as AWS Firewall Manager, unless your code sets `WebACLId`.

**Destroying a distribution takes the site down, and its `cloudfront.net` name never comes back.** Deploy first disables the distribution, and then waits until every edge location has stopped it. This takes some minutes. If you interrupt it, the distribution stays disabled, and the next destroy goes on from there.

If a deploy stops while it creates a distribution, CloudFront might have made it although Notation has no record of it. Look for it in CloudFront before you deploy again, and delete it if you don't need it.

### Parameters of a distribution

| Parameter              | Description                                                                                                                                                                       |
| :--------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Enabled`              | Required. Whether the distribution answers requests                                                                                                                               |
| `Origins`              | Required. Each has an `Id`, a `DomainName` and exactly one of `S3OriginConfig`, `CustomOriginConfig` and `VpcOriginConfig`. A bucket that is a website needs `CustomOriginConfig` |
| `DefaultCacheBehavior` | Required. What to do with a request that matches no other behavior                                                                                                                |
| `CacheBehaviors`       | Behaviors with a `PathPattern`, in the order in which CloudFront tries them                                                                                                       |
| `OriginCustomHeaders`  | [Headers](#headers-with-a-secret) for each origin                                                                                                                                 |
| `OriginGroups`         | Pairs of origins. The second member takes over when the first answers with one of the `StatusCodes`                                                                               |
| `Aliases`              | Your own domain names, in lowercase                                                                                                                                               |
| `ViewerCertificate`    | A certificate of ACM or IAM. Defaults to the one of `cloudfront.net`                                                                                                              |
| `CustomErrorResponses` | Pages and cache times for errors. `ErrorCachingMinTTL` is required in each                                                                                                        |
| `DefaultRootObject`    | The object for `/`, such as `"index.html"`                                                                                                                                        |
| `WebACLId`             | The ARN of a [web ACL](./wafv2.md#web-acl) with the scope `"CLOUDFRONT"`                                                                                                          |
| `Logging`              | Access logs in an S3 bucket, as `{ Enabled: true, Bucket: "logs.s3.amazonaws.com" }`. Defaults to off                                                                             |
| `PriceClass`           | `"PriceClass_100"`, `"PriceClass_200"` or `"PriceClass_All"`, which is the default                                                                                                |
| `HttpVersion`          | `"http1.1"`, `"http2"`, `"http3"` or `"http2and3"`. Defaults to `"http2"`                                                                                                         |
| `IsIPV6Enabled`        | Defaults to `true`                                                                                                                                                                |
| `Restrictions`         | The countries that can or can't see the site. Defaults to no restriction                                                                                                          |
| `Comment`              | At most 128 characters                                                                                                                                                            |
| `Tags`                 | Up to 50 tags, as an object. Deploy removes a tag that isn't in your code                                                                                                         |

A behavior needs a `TargetOriginId`, a `ViewerProtocolPolicy` and a `CachePolicyId`. It can also set `OriginRequestPolicyId`, `ResponseHeadersPolicyId`, `AllowedMethods`, `CachedMethods`, `Compress`, `TrustedKeyGroups`, `TrustedSigners`, `FunctionAssociations`, `LambdaFunctionAssociations`, `RealtimeLogConfigArn`, `GrpcConfig`, `SmoothStreaming` and `FieldLevelEncryptionId`.

The resource can't make a staging distribution or a distribution with tenants. It also leaves out the older cache settings `ForwardedValues`, `MinTTL`, `DefaultTTL` and `MaxTTL`, which a cache policy replaces, and a VPC origin of another account.

## Cache policy

This policy caches pages for an hour, with a separate copy for each value of the query string `page`:

```ts [infra/cdn.ts]
import { CloudFrontCachePolicy } from "@notation/aws/resources/cloudfront";

export const pages = new CloudFrontCachePolicy("pages", {
  config: {
    Name: "shop-pages",
    MinTTL: 0,
    DefaultTTL: 3600,
    MaxTTL: 86400,
    ParametersInCacheKeyAndForwardedToOrigin: {
      EnableAcceptEncodingGzip: true,
      EnableAcceptEncodingBrotli: true,
      HeadersConfig: { HeaderBehavior: "none" },
      CookiesConfig: { CookieBehavior: "none" },
      QueryStringsConfig: {
        QueryStringBehavior: "whitelist",
        QueryStrings: { Quantity: 1, Items: ["page"] },
      },
    },
  },
});
```

Use the output `Id` as the `CachePolicyId` of a cache behavior.

| Parameter                                  | Description                                                                            |
| :----------------------------------------- | :------------------------------------------------------------------------------------- |
| `Name`                                     | Required. 1 to 128 letters, digits, `-` and `_`. It can't start with `managed`         |
| `Comment`                                  | At most 128 characters. Defaults to `""`                                               |
| `MinTTL`, `DefaultTTL`, `MaxTTL`           | Required. Seconds from `0` to `3153600000`, in ascending order                         |
| `ParametersInCacheKeyAndForwardedToOrigin` | Required. What goes in the cache key. CloudFront also sends these values to the origin |

`EnableAcceptEncodingBrotli` is `false` if you leave it out. With a `MaxTTL` of `0`, both encoding flags must be `false` and each behavior `"none"`.

`HeaderBehavior` is `"none"` or `"whitelist"`. `CookieBehavior` and `QueryStringBehavior` can also be `"allExcept"` or `"all"`. Only `"whitelist"` and `"allExcept"` take a list, of up to 10 names.

## Origin request policy

An origin request policy sends values to the origin without adding them to the cache key. This policy sends the country of the viewer:

```ts [infra/cdn.ts]
import { CloudFrontOriginRequestPolicy } from "@notation/aws/resources/cloudfront";

export const country = new CloudFrontOriginRequestPolicy("country", {
  config: {
    Name: "shop-country",
    HeadersConfig: {
      HeaderBehavior: "whitelist",
      Headers: { Quantity: 1, Items: ["CloudFront-Viewer-Country"] },
    },
    CookiesConfig: { CookieBehavior: "none" },
    QueryStringsConfig: { QueryStringBehavior: "all" },
  },
});
```

`Name` and `Comment` follow the same rules as in a cache policy. `HeadersConfig`, `CookiesConfig` and `QueryStringsConfig` are required.

| Behavior                            | What goes to the origin                                               | For                             |
| :---------------------------------- | :-------------------------------------------------------------------- | :------------------------------ |
| `"none"`                            | Nothing but the values of the cache policy                            | Headers, cookies, query strings |
| `"whitelist"`                       | Only the names in the list                                            | Headers, cookies, query strings |
| `"allExcept"`                       | Everything but the names in the list                                  | Headers, cookies, query strings |
| `"all"`                             | Everything                                                            | Cookies, query strings          |
| `"allViewer"`                       | All headers of the viewer                                             | Headers                         |
| `"allViewerAndWhitelistCloudFront"` | All headers of the viewer, and the `CloudFront-*` headers in the list | Headers                         |

## Origin access control

With an origin access control, CloudFront signs its requests, so that a bucket can refuse requests that don't come through CloudFront:

```ts [infra/cdn.ts]
import { CloudFrontOriginAccessControl } from "@notation/aws/resources/cloudfront";

export const assetsAccess = new CloudFrontOriginAccessControl("assets-access", {
  config: {
    Name: "shop-assets",
    SigningProtocol: "sigv4",
    SigningBehavior: "always",
    OriginAccessControlOriginType: "s3",
  },
});
```

Use the output `Id` as the `OriginAccessControlId` of the distribution's origin. The policy of the bucket must also allow the distribution to read it.

| Parameter                       | Description                                                                                                                                                                     |
| :------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Name`                          | Required. 1 to 64 characters                                                                                                                                                    |
| `Description`                   | At most 256 characters. Defaults to `""`                                                                                                                                        |
| `SigningProtocol`               | Required. `"sigv4"`, or `"sigv4a"` for the origin types `"s3"` and `"lambda"`                                                                                                   |
| `SigningBehavior`               | Required. `"always"`, `"never"` or `"no-override"`, which signs only requests without an `Authorization` header from the viewer. `"always-amz-auth"` works only with `"lambda"` |
| `OriginAccessControlOriginType` | Required. `"s3"`, `"lambda"`, `"mediastore"` or `"mediapackagev2"`                                                                                                              |

CloudFront refuses to change `SigningProtocol` and `OriginAccessControlOriginType` while a distribution uses the origin access control.

## Public key

CloudFront checks a signed URL or cookie with a public key, and you sign with the private key. Create the pair yourself, and keep the private key out of your code:

```sh [Terminal]
openssl ecparam -name prime256v1 -genkey -noout -out private-key.pem
openssl ec -in private-key.pem -pubout -out infra/public-key.pem
```

Then declare the public key:

```ts [infra/downloads.ts]
import { readFileSync } from "node:fs";
import { CloudFrontPublicKey } from "@notation/aws/resources/cloudfront";

export const signer = new CloudFrontPublicKey("signer-2027", {
  config: {
    CallerReference: "shop-signer-2027",
    Name: "shop-signer-2027",
    EncodedKey: readFileSync("infra/public-key.pem", "utf8"),
  },
});
```

Use the output `Id` in the `Items` of a [key group](#key-group).

| Parameter         | Description                                                                                                                                                                 |
| :---------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CallerReference` | Required and fixed. 1 to 128 characters, such as the name. Must be unique in the account                                                                                    |
| `Name`            | Required and fixed. 1 to 128 letters, digits, `-` and `_`                                                                                                                   |
| `EncodedKey`      | Required and fixed. An RSA 2048-bit or ECDSA P-256 key that starts with `-----BEGIN PUBLIC KEY-----`. Notation refuses the older form `BEGIN RSA PUBLIC KEY`, so convert it |
| `Comment`         | At most 128 characters. Defaults to `""`                                                                                                                                    |

**To rotate a key, declare a second public key with another ID, name and caller reference.** Add it to the key group, and remove the old key after its signatures have expired. If you change a fixed parameter instead, deploy deletes the key before it creates the new one. CloudFront refuses this while a key group uses the key, and the deploy stops.

Deploy doesn't notice a change of a fixed parameter outside Notation, but CloudFront doesn't allow one. An account can have 10 public keys by default.

## Key group

A key group makes a cache behavior serve only requests whose URL or cookie is signed with one of your private keys. This group uses the public key from above:

```ts [infra/downloads.ts]
import { CloudFrontKeyGroup } from "@notation/aws/resources/cloudfront";

export const downloads = new CloudFrontKeyGroup("downloads", {
  config: {
    Name: "shop-downloads",
    Items: [signer.outputRef("Id")], // <- the IDs of public keys
  },
});
```

**When you remove a key from `Items`, CloudFront stops accepting URLs and cookies signed with it.** To rotate a key, add the new one first, and remove the old one after its signatures have expired.

`Name` has 1 to 128 letters, digits, `-` and `_`. `Items` has 1 to 5 IDs by default, in any order. Write each ID once, because CloudFront drops repeated IDs and every deploy would then show a change. `Comment` has at most 128 characters.

## Monitoring subscription

A monitoring subscription turns on additional CloudWatch metrics for a distribution. **AWS charges for these metrics.**

```ts [infra/metrics.ts]
import { CloudFrontMonitoringSubscription } from "@notation/aws/resources/cloudfront";

export const metrics = new CloudFrontMonitoringSubscription("metrics", {
  config: {
    DistributionId: "E1PA6795UKMFR9",
    MonitoringSubscription: {
      RealtimeMetricsSubscriptionConfig: {
        RealtimeMetricsSubscriptionStatus: "Enabled",
      },
    },
  },
});
```

**Always use `"Enabled"`.** CloudFront accepts `"Disabled"` but stores nothing, so each deploy would create the subscription again. To turn the metrics off, remove the resource from your code.

Both parameters are required, and deploy refuses to change them. Deploy only checks that the subscription exists.

## Real-time log configuration

A real-time log configuration sends a share of the requests to a Kinesis data stream. Create the stream and the role outside Notation:

```ts [infra/logs.ts]
import { CloudFrontRealtimeLogConfig } from "@notation/aws/resources/cloudfront";

export const requests = new CloudFrontRealtimeLogConfig("requests", {
  config: {
    Name: "shop-requests",
    SamplingRate: 10, // <- percent of requests
    Fields: ["timestamp", "c-ip", "sc-status", "cs-uri-stem"],
    EndPoints: [
      {
        StreamType: "Kinesis",
        KinesisStreamConfig: {
          RoleARN: "arn:aws:iam::123456789012:role/shop-request-logs",
          StreamARN:
            "arn:aws:kinesis:us-east-1:123456789012:stream/shop-requests",
        },
      },
    ],
  },
});
```

**CloudFront doesn't check that the stream and the role exist.** Deploy then succeeds. The role must let `cloudfront.amazonaws.com` assume it, and allow `kinesis:DescribeStreamSummary`, `kinesis:DescribeStream`, `kinesis:PutRecord` and `kinesis:PutRecords` on the stream.

| Parameter      | Description                                                                  |
| :------------- | :--------------------------------------------------------------------------- |
| `Name`         | Required. 1 to 64 letters, digits and `+=,.@_-`. Deploy refuses to change it |
| `SamplingRate` | Required. A whole number from `1` to `100`                                   |
| `Fields`       | Required. At least one field, in any order                                   |
| `EndPoints`    | Required. Exactly one stream                                                 |

CloudFront returns `Fields` in an order of its own, whatever order your code has. It is the order of the fields in the type of `Fields`.

## Continuous deployment policy

A continuous deployment policy sends part of the traffic of a primary distribution to a staging distribution. This policy sends 5%:

```ts [infra/staging.ts]
import { CloudFrontContinuousDeploymentPolicy } from "@notation/aws/resources/cloudfront";

export const canary = new CloudFrontContinuousDeploymentPolicy("canary", {
  config: {
    Enabled: true,
    StagingDistributionDnsNames: {
      Quantity: 1,
      Items: ["d111111abcdef8.cloudfront.net"],
    },
    TrafficConfig: {
      Type: "SingleWeight",
      SingleWeightConfig: { Weight: 0.05 },
    },
  },
});
```

The staging distribution must be enabled, and no other policy can use it. CloudFront sets the policy on the staging distribution itself. Set the output `Id` as the `ContinuousDeploymentPolicyId` of the primary distribution in CloudFront. `CloudFrontDistribution` can't set it, but keeps it.

**Set `Enabled: false` in your code when you promote the staging distribution.** CloudFront disables the policy during the promotion. With `Enabled: true` in your code, the next deploy enables it again and sends traffic to the staging distribution.

| Parameter                     | Description                                                                                                                                                                              |
| :---------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Enabled`                     | Required. Whether CloudFront sends traffic to the staging distribution                                                                                                                   |
| `StagingDistributionDnsNames` | Required. Exactly one `cloudfront.net` domain name                                                                                                                                       |
| `TrafficConfig`               | With the type `"SingleWeight"`, a `Weight` from `0` to `0.15` and an optional `SessionStickinessConfig`. With `"SingleHeader"`, a `Header` that starts with `aws-cf-cd-` and its `Value` |

Before you delete the policy, remove it from the primary distribution. CloudFront also refuses the delete while a change of the staging distribution is still deploying, so deploy again after a few minutes.

## Field-level encryption profile

A profile names the form fields that CloudFront encrypts with a public key. Only the holder of the private key can then read them behind the origin:

```ts [infra/cdn.ts]
import { CloudFrontFieldLevelEncryptionProfile } from "@notation/aws/resources/cloudfront";

export const cards = new CloudFrontFieldLevelEncryptionProfile("cards", {
  config: {
    Name: "shop-cards",
    CallerReference: "shop-cards",
    EncryptionEntities: {
      Quantity: 1,
      Items: [
        {
          PublicKeyId: "K2JCJMDEHXQW5F",
          ProviderId: "shop",
          FieldPatterns: { Quantity: 1, Items: ["card_*"] },
        },
      ],
    },
  },
});
```

| Parameter            | Description                                                                                                                                                                  |
| :------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Name`               | Required. 1 to 128 letters, digits, `_` and `-`                                                                                                                              |
| `CallerReference`    | Required. 1 to 128 characters, unique among the profiles of the account. Can't change                                                                                        |
| `EncryptionEntities` | Required. Exactly one entry, with a public key and 1 to 10 field names. A name can end with `*`. CloudFront can return the names in [another order](#lists-in-another-order) |
| `Comment`            | Up to 128 characters                                                                                                                                                         |

Notation has no class for the field-level encryption configuration that puts a profile to use, so create it with another tool. CloudFront refuses to delete a profile that a configuration uses.

**CloudFront refuses to delete the public key while the profile names it.** To change to another key, add the new [`CloudFrontPublicKey`](#public-key) next to the old one, and use its ID in the profile. Remove the old key in a later deploy. Don't change `EncodedKey` of a key that a profile uses.

## Resource policy

This policy lets another account use a [VPC origin](#vpc-origin):

```ts [infra/cdn.ts]
import { CloudFrontResourcePolicy } from "@notation/aws/resources/cloudfront";

const origin = "arn:aws:cloudfront::123456789012:vpcorigin/vo_EXAMPLE";

export const sharing = new CloudFrontResourcePolicy("sharing", {
  config: {
    ResourceArn: origin,
    PolicyDocument: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::210987654321:root" },
          Action: "cloudfront:GetVpcOrigin",
          Resource: origin,
        },
      ],
    }),
  },
});
```

Both parameters are required, and `ResourceArn` can't change. Write the principal as an ARN and not as an account ID. CloudFront returns the ARN, so every deploy would show a change.

Deploy fails if the origin already has a policy. **If someone else adds a policy between this check and the create, deploy overwrites it.** Destroying the resource removes the policy, and the other account loses access. CloudFront refuses this while it still deploys a new origin.

## Response headers policy

This policy sets security headers and a header of your own, and removes `Server`:

```ts [infra/headers.ts]
import { CloudFrontResponseHeadersPolicy } from "@notation/aws/resources/cloudfront";

export const headers = new CloudFrontResponseHeadersPolicy("headers", {
  config: {
    Name: "shop-headers",
    Comment: "Headers of the shop",
    CustomHeadersConfig: {
      Quantity: 1,
      Items: [{ Header: "x-shop", Value: "eu", Override: true }],
    },
    RemoveHeadersConfig: { Quantity: 1, Items: [{ Header: "Server" }] },
  },
});
```

The policy can also have a `CorsConfig`, a `SecurityHeadersConfig` and a `ServerTimingHeadersConfig`. `Quantity` is the number of `Items`.

You can leave out the security headers that you don't need, and `AccessControlExposeHeaders` in a `CorsConfig`. Deploy removes one that someone else adds to an object in your code. `ServerTimingHeadersConfig` needs a `SamplingRate` if `Enabled` is `true`.

## VPC origin

A VPC origin lets CloudFront reach a load balancer or an EC2 instance in a private subnet:

```ts [infra/origin.ts]
import { CloudFrontVpcOrigin } from "@notation/aws/resources/cloudfront";

export const api = new CloudFrontVpcOrigin("api-origin", {
  config: {
    VpcOriginEndpointConfig: {
      Name: "shop-api",
      Arn: "arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/shop/0a1b2c3d4e5f6071",
      HTTPPort: 80,
      HTTPSPort: 443,
      OriginProtocolPolicy: "https-only",
      OriginSslProtocols: { Quantity: 1, Items: ["TLSv1.2"] },
      IpAddressType: "ipv4",
    },
  },
});
```

- Without `OriginSslProtocols`, CloudFront also allows TLS 1.0 and 1.1. `IpAddressType` is `"ipv4"` by default.
- CloudFront refuses to change or delete the origin while a distribution uses it, even a disabled one.
- Deploy waits for CloudFront, which can take 10 minutes for a create.
- [Tags](#tags) can't change.

## Trust store

A trust store has the certificate authorities that CloudFront checks the certificates of viewers with. CloudFront reads them from a PEM file in S3:

```ts [infra/trust.ts]
import { CloudFrontTrustStore } from "@notation/aws/resources/cloudfront";

export const partners = new CloudFrontTrustStore("partners", {
  config: {
    Name: "shop-partners",
    CaCertificatesBundleSource: {
      CaCertificatesBundleS3Location: {
        Bucket: "shop-certificates",
        Key: "partners-1.pem",
        Region: "eu-west-1",
      },
    },
  },
});
```

**Deploy can't see that the content of the file changed.** Upload new certificates under another `Key`, or set `Version`, and change your code. Deploy also can't see whether someone loaded another file outside your code.

`UseClientCertificateOCSPEndpoint` is optional and `false` by default. A change of it makes CloudFront read the file again, so keep the file. `Name` and the [tags](#tags) can't change.

## Connection group

A connection group has the domain name that viewers of several distribution tenants connect to:

```ts [infra/tenants.ts]
import { CloudFrontConnectionGroup } from "@notation/aws/resources/cloudfront";

export const tenants = new CloudFrontConnectionGroup("tenants", {
  config: { Name: "shop-tenants", Ipv6Enabled: true, Enabled: true },
});

export const target = tenants.outputRef("RoutingEndpoint");
```

`AnycastIpListId` and `ViewerFallback` are optional. You can change them, but not remove them. `Name` and the [tags](#tags) can't change.

Point the DNS records of the tenants to the output `RoutingEndpoint`. **If you delete the group, this domain name is lost**, and a new group gets another one. Deploy first disables the group and then deletes it. CloudFront refuses both while a tenant uses the group.

## Function

A CloudFront function is a small piece of JavaScript that runs at the edge for each request or response of a cache behavior. This one sends visitors of an old page to the new one:

```ts [infra/redirect.ts]
import { CloudFrontFunction } from "@notation/aws/resources/cloudfront";

export const redirect = new CloudFrontFunction("redirect", {
  config: {
    Name: "shop-redirect",
    FunctionConfig: {
      Comment: "Redirects of the shop",
      Runtime: "cloudfront-js-2.0",
    },
    FunctionCode: `
      function handler(event) {
        if (event.request.uri !== "/old") return event.request;
        return {
          statusCode: 301,
          headers: { location: { value: "/new" } },
        };
      }
    `,
    Tags: { team: "shop" },
  },
});

export const arn = redirect.outputRef("Arn");
```

**Deploy publishes the function after each change**, and every distribution that uses it then runs the new code. CloudFront also accepts code that doesn't compile, so test the code first. It can have up to 10,240 bytes.

- Deploy compares the published function with your code, and publishes yours again if someone else has published another. An update also overwrites a change that someone saved in CloudFront but didn't publish.
- To read a [key-value store](#key-value-store), set `KeyValueStoreAssociations: { Quantity: 1, Items: [{ KeyValueStoreARN: routes.outputRef("ARN") }] }` in `FunctionConfig`. A function can have one store, and needs the runtime `cloudfront-js-2.0`. Deploy keeps a store that someone else added, unless you change the runtime to `cloudfront-js-1.0`.
- A new `Name` makes a new function. Deploy deletes the old one afterwards, which CloudFront refuses while a distribution uses it.
- **Don't put a secret in the code.** The state has only a hash of `FunctionCode`, but anyone who can read the function in CloudFront can see it. Deploy refuses a credential anywhere in the config. Put the value into a key-value store instead.
- If a deploy stops while it creates a function, the next one can refuse the name. Delete the function if that deploy made it, then deploy again.

Destroying a function loses nothing that isn't in your code.

## Key-value store

A key-value store has data that CloudFront Functions read at the edge, such as redirects. Deploy never replaces it:

```ts [infra/routes.ts]
import { CloudFrontKeyValueStore } from "@notation/aws/resources/cloudfront";

export const routes = new CloudFrontKeyValueStore("routes", {
  config: {
    Name: "shop-routes",
    Comment: "Redirects of the shop",
    ImportSource: {
      SourceType: "S3",
      SourceARN: "arn:aws:s3:::shop-data/routes.json",
    },
    Tags: { team: "shop" },
  },
});

export const arn = routes.outputRef("ARN");
```

Notation manages the store, but not its pairs. Your application or the AWS CLI changes them with the KeyValueStore API. `ImportSource` is optional and fills the new store from a file such as `{ "data": [{ "key": "/old", "value": "/new" }] }`, with up to 5 MiB.

- **Destroying the store deletes all of its pairs.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first. CloudFront refuses it while a function uses the store. Remove the store from the function and publish the function first.
- **Deploy refuses a change of `Name` or `ImportSource`, and a replacement that you ask for**, because a new store would lose the pairs. To move to another name, declare a second store with its own ID, copy the pairs and move the functions to it, then remove the first one. Keep `ImportSource` in your code after the first deploy. Deploy doesn't notice a change of the file.
- If the import fails, the store is empty and can't be used. Delete it in CloudFront, fix the file, then deploy again.
- CloudFront finds a store by its name, so deploy also compares the `Id`. If someone deletes your store and makes another with the name, deploy doesn't change or delete theirs.
- If a deploy stops while it creates a store, the next one refuses the name. Delete the store if that deploy made it, then deploy again.

The outputs are `Id` and `ARN`. A function takes the `ARN`.

The live test covers an import from S3, the comment and the tags. It doesn't use the store in a function.

## Tags

The distribution, the function and the key-value store take tags as an object, such as `{ team: "shop" }`. Deploy changes them in place, and removes a tag that isn't in your code.

The VPC origin, trust store and connection group take tags as `Tags: { Items: [{ Key: "team", Value: "shop" }] }`. Deploy sets them only when it creates the resource, and refuses a later change. Change them in CloudFront instead and leave your code as it is.

## AWS permissions

The identity that deploys needs the `cloudfront` actions of each resource that you use:

| Resource                                                | Actions                                                                                                                                                                                                             |
| :------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Distribution                                            | `CreateDistribution`, `GetDistribution`, `UpdateDistribution`, `DeleteDistribution`, `DisassociateDistributionWebACL`, `ListTagsForResource`, `TagResource`, `UntagResource`                                        |
| Cache policy                                            | `CreateCachePolicy`, `GetCachePolicy`, `UpdateCachePolicy`, `DeleteCachePolicy`                                                                                                                                     |
| Origin request policy                                   | `CreateOriginRequestPolicy`, `GetOriginRequestPolicy`, `UpdateOriginRequestPolicy`, `DeleteOriginRequestPolicy`                                                                                                     |
| Origin access control                                   | `CreateOriginAccessControl`, `GetOriginAccessControl`, `UpdateOriginAccessControl`, `DeleteOriginAccessControl`                                                                                                     |
| Public key                                              | `CreatePublicKey`, `GetPublicKey`, `UpdatePublicKey`, `DeletePublicKey`                                                                                                                                             |
| Key group                                               | `CreateKeyGroup`, `GetKeyGroup`, `UpdateKeyGroup`, `DeleteKeyGroup`                                                                                                                                                 |
| Monitoring subscription                                 | `CreateMonitoringSubscription`, `GetMonitoringSubscription`, `DeleteMonitoringSubscription`                                                                                                                         |
| Real-time log configuration                             | `CreateRealtimeLogConfig`, `GetRealtimeLogConfig`, `UpdateRealtimeLogConfig`, `DeleteRealtimeLogConfig`, and `iam:PassRole` on the role                                                                             |
| Continuous deployment policy                            | `CreateContinuousDeploymentPolicy`, `GetContinuousDeploymentPolicy`, `UpdateContinuousDeploymentPolicy`, `DeleteContinuousDeploymentPolicy`                                                                         |
| Field-level encryption profile                          | `CreateFieldLevelEncryptionProfile`, `GetFieldLevelEncryptionProfile`, `UpdateFieldLevelEncryptionProfile`, `DeleteFieldLevelEncryptionProfile`                                                                     |
| Resource policy                                         | `PutResourcePolicy`, `GetResourcePolicy`, `DeleteResourcePolicy`                                                                                                                                                    |
| Response headers policy                                 | `CreateResponseHeadersPolicy`, `GetResponseHeadersPolicy`, `UpdateResponseHeadersPolicy`, `DeleteResponseHeadersPolicy`                                                                                             |
| VPC origin                                              | `CreateVpcOrigin`, `GetVpcOrigin`, `UpdateVpcOrigin`, `DeleteVpcOrigin`, and `ec2:DescribeInstances` for an EC2 instance                                                                                            |
| Trust store                                             | `CreateTrustStore`, `GetTrustStore`, `UpdateTrustStore`, `DeleteTrustStore`, and `s3:GetObject` on the file, or `s3:GetObjectVersion` with `Version`                                                                |
| Connection group                                        | `CreateConnectionGroup`, `GetConnectionGroup`, `UpdateConnectionGroup`, `DeleteConnectionGroup`                                                                                                                     |
| Function                                                | `CreateFunction`, `DescribeFunction`, `GetFunction`, `UpdateFunction`, `PublishFunction`, `DeleteFunction`, `ListTagsForResource`, `TagResource`, `UntagResource`                                                   |
| Key-value store                                         | `CreateKeyValueStore`, `DescribeKeyValueStore`, `UpdateKeyValueStore`, `DeleteKeyValueStore`, `ListTagsForResource`, `TagResource`, `UntagResource`. An import also needs `s3:GetObject` and `s3:GetBucketLocation` |
| `Tags` of a VPC origin, trust store or connection group | `TagResource`                                                                                                                                                                                                       |
