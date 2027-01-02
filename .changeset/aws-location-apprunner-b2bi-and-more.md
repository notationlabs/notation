---
"@notation/aws": minor
---

Add 28 resources of 7 optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-apprunner`, and import its classes from the path of the service, such as `@notation/aws/resources/apprunner`:

- `apprunner`: `AppRunnerCustomDomain`, `AppRunnerService` and `AppRunnerVpcConnector`
- `b2bi`: `B2BDataInterchangeCapability`, `B2BDataInterchangePartnership` and `B2BDataInterchangeProfile`
- `chatbot`: `ChatbotChimeWebhookConfiguration`, `ChatbotCustomAction`, `ChatbotMicrosoftTeamsChannelConfiguration` and `ChatbotSlackChannelConfiguration`
- `deadline`: `DeadlineCloudFarm`, `DeadlineCloudFleet`, `DeadlineCloudLimit` and `DeadlineCloudMonitor`
- `direct-connect`: `DirectConnectGateway`, `DirectConnectInterconnect`, `DirectConnectLag` and `DirectConnectResiliencyGroup`
- `location`: `LocationGeofenceCollection`, `LocationPlaceIndex`, `LocationRouteCalculator`, `LocationTracker` and `LocationTrackerConsumer`
- `resiliencehubv2`: `ResilienceHubV2Policy`, `ResilienceHubV2Service`, `ResilienceHubV2ServiceFunction`, `ResilienceHubV2System` and `ResilienceHubV2UserJourney`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
