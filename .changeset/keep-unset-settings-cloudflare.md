---
"@notation/cloudflare": minor
---

An update of these Cloudflare resources now keeps the settings that your code leaves out, such as a description that someone added in the dashboard. Before, many updates removed them, and the plan didn't show it:

- Access MCP portals and servers
- API Shield user labels
- device posture rules, device profiles and digital experience tests
- Email Security allow policies, blocked senders, domains and trusted domains
- Gateway traffic profiles
- health checks, load balancer monitors and load balancer pools
- Magic Transit GRE tunnels, routes, site LANs and site WANs
- notification policies
- issue automations
- vulnerability scanner target environments
- leaked credential detections
- waiting rooms

Deploy reads the resource before the update, and sends these settings back. It still removes a setting that you delete from your code. It doesn't send back a setting that can contain a secret, or that Cloudflare doesn't return in full. An update that changes the type of a monitor, a posture rule or a notification policy also leaves out the settings that depend on the type. The description of each resource names these.

If Cloudflare refuses a setting that deploy sent back, the error names it. Set it in your code then.

A load balancer monitor without a `MonitorType` now has the type `http`, which is Cloudflare's default. The plan shows it if someone has changed the type in the dashboard.
