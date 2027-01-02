import { NotificationsWebhook } from "src/resources/notifications";
import { example as webhookExample } from "./notifications-webhook.example";

export const example = (prefix: string) => {
  const { dependencies, config: webhook } = webhookExample(prefix);
  const alerts = new NotificationsWebhook("alerts", {
    dependencies,
    config: webhook,
  });
  const webhooks = [{ id: alerts.outputRef("WebhookId") }];
  const config = {
    PolicyName: prefix,
    AlertType: "incident_alert" as const,
    Description: "Created",
    Enabled: false,
    Filters: { incident_impact: ["INCIDENT_IMPACT_CRITICAL" as const] },
    // Nobody receives mail for example.com.
    Mechanisms: { email: [{ id: `${prefix}@example.com` }], webhooks },
  };
  const changed = {
    ...config,
    PolicyName: `${prefix}-changed`,
    Description: "Changed",
    Filters: {
      incident_impact: [
        "INCIDENT_IMPACT_CRITICAL" as const,
        "INCIDENT_IMPACT_MAJOR" as const,
      ],
    },
    Mechanisms: { webhooks },
  };
  return {
    dependencies: { alerts },
    config,
    changed,
    // Differs from `config` too. Deploy takes the previous value for a stale
    // read for a few seconds after an update.
    drift: {
      ...changed,
      PolicyName: `${prefix}-drifted`,
      Description: "Drifted",
    },
    // A read can miss a new policy for a second or two.
    createLag: 5,
  };
};
