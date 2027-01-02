# Amazon Transcribe

Amazon Transcribe turns speech into text. These resources teach it your terms, hide words, and sort the calls that it analyses.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                         | Manages                                        | Status       |
| :------------------------------------------------------------ | :--------------------------------------------- | :----------- |
| [`TranscribeVocabulary`](#vocabulary)                         | Terms that Transcribe should recognise         | **Untested** |
| [`TranscribeVocabularyFilter`](#vocabulary-filter)            | Words that Transcribe masks, removes or tags   | **Untested** |
| [`TranscribeMedicalVocabulary`](#medical-vocabulary)          | Terms that Transcribe Medical should recognise | **Untested** |
| [`TranscribeCallAnalyticsCategory`](#call-analytics-category) | Rules that flag matching calls                 | **Untested** |

Transcribe is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-transcribe")
```

Import the classes from `@notation/aws/resources/transcribe`. Names are fixed, and deploy fails if the name already exists. The resources have no `Tags`, because Transcribe doesn't return the ARN that deploy needs to read them.

## Vocabulary

A vocabulary file lists terms and how to write them, such as the names of products. Upload it to S3 in the same region:

```ts [infra/calls.ts]
import { TranscribeVocabulary } from "@notation/aws/resources/transcribe";

export const products = new TranscribeVocabulary("calls:products", {
  config: {
    VocabularyName: "shop-products",
    LanguageCode: "en-GB",
    VocabularyFileUri: "s3://shop-calls/vocabulary/products-v1.txt",
  },
});
```

Deploy waits until Transcribe has processed the file. **Upload a changed file under a new name**, such as `products-v2.txt`, because deploy only notices another URI.

`Phrases` takes a list of terms in place of `VocabularyFileUri`. Set exactly one of them. AWS advises against `Phrases` for new vocabularies.

## Vocabulary filter

The words of a filter can be in your code:

```ts [infra/calls.ts]
import { TranscribeVocabularyFilter } from "@notation/aws/resources/transcribe";

export const internalNames = new TranscribeVocabularyFilter("calls:internal", {
  config: {
    VocabularyFilterName: "shop-internal-names",
    LanguageCode: "en-GB",
    Words: ["bluebird", "redwood"],
  },
});
```

Or set `VocabularyFilterFileUri` to a file in S3 with one word on each line. Set exactly one of the two. `LanguageCode` can't change. Each transcription job chooses whether to mask, remove or tag the words.

## Medical vocabulary

Amazon Transcribe Medical has vocabularies of its own. The terms come from a file in S3, in the same region:

```ts [infra/calls.ts]
import { TranscribeMedicalVocabulary } from "@notation/aws/resources/transcribe";

export const medicines = new TranscribeMedicalVocabulary("calls:medicines", {
  config: {
    VocabularyName: "clinic-medicines",
    LanguageCode: "en-US",
    VocabularyFileUri: "s3://clinic-calls/vocabulary/medicines-v1.txt",
  },
});
```

`LanguageCode` must be `"en-US"`, although the type allows others. As with a vocabulary, upload a changed file under a new name. Deploy then replaces all terms, and waits until Transcribe has processed the file.

## Access and encryption

Vocabularies and vocabulary filters both have these options. Medical vocabularies don't:

- `DataAccessRoleArn` is an IAM role that can read the file in S3.
- `EncryptionConfiguration` has the ARN of your `KMSKey`, and an optional `KMSEncryptionContext`. Set `DataAccessRoleArn` to a role that can use the key. Without this option, AWS uses its own key.

Transcribe never returns the terms or the URI of the file, so deploy can't see whether they differ from your code.

## Call analytics category

A category flags the calls that match its rules. This one finds calls in which a customer asks to cancel:

```ts [infra/calls.ts]
import { TranscribeCallAnalyticsCategory } from "@notation/aws/resources/transcribe";

export const cancellations = new TranscribeCallAnalyticsCategory(
  "calls:cancellations",
  {
    config: {
      CategoryName: "shop-cancellations",
      InputType: "POST_CALL",
      Rules: [
        {
          TranscriptFilter: {
            TranscriptFilterType: "EXACT",
            ParticipantRole: "CUSTOMER",
            Targets: ["cancel my order"],
          },
        },
      ],
    },
  },
);
```

**A category applies to every matching call in the account and region** that you submit after the deploy. `InputType` is `"POST_CALL"` or `"REAL_TIME"`, and can't change. A category for real-time calls only takes `TranscriptFilter`. The others are `NonTalkTimeFilter`, `InterruptionFilter` and `SentimentFilter`.

## Permissions

| Resource                | Permissions                                                                                                                                |
| :---------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- |
| Vocabulary              | `CreateVocabulary`, `GetVocabulary`, `UpdateVocabulary` and `DeleteVocabulary` of `transcribe`                                             |
| Vocabulary filter       | `CreateVocabularyFilter`, `GetVocabularyFilter`, `UpdateVocabularyFilter` and `DeleteVocabularyFilter` of `transcribe`                     |
| Medical vocabulary      | `CreateMedicalVocabulary`, `GetMedicalVocabulary`, `UpdateMedicalVocabulary` and `DeleteMedicalVocabulary` of `transcribe`                 |
| Call analytics category | `CreateCallAnalyticsCategory`, `GetCallAnalyticsCategory`, `UpdateCallAnalyticsCategory` and `DeleteCallAnalyticsCategory` of `transcribe` |

With `DataAccessRoleArn`, deploy also needs `iam:PassRole` for that role.
