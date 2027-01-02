---
"@notation/aws": minor
---

Add 23 resources of 14 optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-mq`, and import its classes from the path of the service, such as `@notation/aws/resources/mq`:

- `appflow`: `AppflowFlow`
- `application-signals`: `ApplicationSignalsServiceLevelObjective`
- `config-service`: `AWSConfigAggregationAuthorization` and `AWSConfigConnector`
- `dataexchange`: `DataExchangeEventAction` and `DataExchangeRevision`
- `deadline`: `DeadlineCloudFarmMember`, `DeadlineCloudFleetMember`, `DeadlineCloudLicenseEndpoint`, `DeadlineCloudMeteredProduct`, `DeadlineCloudQueueEnvironment` and `DeadlineCloudQueueMember`
- `ecr-public`: `ECRPublicPremiumRepository` and `ECRPublicRepository`
- `fis`: `FisExperimentTemplate` and `FisTargetAccountConfiguration`
- `gameliftstreams`: `GameLiftStreamsApplication`
- `greengrassv2`: `GreengrassV2ComponentVersion`
- `location`: `LocationKey`
- `macie2`: `Macie2Member`
- `mq`: `MQUser`
- `s3tables`: `S3TablesNamespace`
- `xray`: `XRaySamplingRule`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
