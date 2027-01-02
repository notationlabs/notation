---
"@notation/aws": minor
---

For most AWS resources, an update now keeps the settings that your code leaves out, such as a filter that someone added in the console. Before, many updates removed them, and the plan didn't show it.

Deploy reads the resource before the update, and sends these settings back. It still removes a setting that you delete from your code. It doesn't send back a setting that can contain a secret, or that AWS doesn't return in full. The description of each resource names these.

If AWS refuses a setting that deploy sent back, the error names it. Set it in your code then.
