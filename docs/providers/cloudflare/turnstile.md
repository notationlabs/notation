# Turnstile

Cloudflare Turnstile checks that a visitor is a person, without a CAPTCHA puzzle. You put a Turnstile widget on a page, such as a signup form. The widget gives the visitor's browser a token, and your server asks Cloudflare whether the token is valid. Notation manages the widgets.

Deploying a widget requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Turnstile Sites Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a widget

Declare a widget with `turnstile.TurnstileWidget` from `@notation/cloudflare/resources`. This widget protects the signup form of a shop:

```ts [infra/signup.ts]
import { deployment } from "@notation/core";
import { turnstile } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const signupWidget = new turnstile.TurnstileWidget("widget:signup", {
  config: {
    WidgetName: `${app}--${stage}--signup`,
    Domains: ["shop.example.com"], // ← also allows its subdomains
    Mode: "managed",
  },
});
```

Put the app and stage in `WidgetName`, so that you can tell the widgets of your stages apart. Cloudflare accepts several widgets with the same name.

`Domains` lists the hostnames of the pages that can show the widget. Write each one in lowercase, without a scheme, a port, a path or a wildcard.

`Mode` says what the visitor sees:

| `Mode` | Visitor sees |
| :--- | :--- |
| `"managed"` | A checkbox, if Cloudflare decides that the visitor needs one |
| `"non-interactive"` | The widget, without anything to click |
| `"invisible"` | No widget |

## Use the sitekey and the secret

Cloudflare gives each widget two values:

- **The sitekey** is public. Your page uses it to show the widget. It is the output `Sitekey`, which you read with `signupWidget.outputRef("Sitekey")`.
- **The secret** is private. Your server sends it to Cloudflare to check a token. **Notation doesn't output the secret or save it in state**, so you copy it from the Cloudflare dashboard.

Deploy the widget first, and copy its secret from the dashboard. Then set the environment variable `TURNSTILE_SECRET` to the secret where you run deploy, and read it with a [source](./secrets.md):

```ts [infra/turnstile-secret.ts]
import { sources } from "@notation/std/resources";

export const turnstileSecret = new sources.Env("turnstile-secret", {
  config: { key: "TURNSTILE_SECRET" },
});
```

Bind both values to the Worker that serves the form:

```ts [runtime/signup.ts]
import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { signupWidget } from "../infra/signup";
import { turnstileSecret } from "../infra/turnstile-secret";

export const signupWorker = $worker({
  id: "signup",
  compatibilityDate: "2026-10-12",
  bindings: () => ({
    TURNSTILE_SITEKEY: signupWidget.outputRef("Sitekey"),
    TURNSTILE_SECRET: turnstileSecret.credentials.value,
  }),
});

export default {
  async fetch(request, env) {
    if (request.method === "GET") {
      return new Response(
        `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
        <form method="POST">
          <div class="cf-turnstile" data-sitekey="${env.TURNSTILE_SITEKEY}"></div>
          <button>Sign up</button>
        </form>`,
        { headers: { "Content-Type": "text/html" } },
      );
    }
    const form = await request.formData();
    const answer = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body: new URLSearchParams({
          secret: env.TURNSTILE_SECRET,
          response: String(form.get("cf-turnstile-response")), // ← the token
        }),
      },
    );
    const { success } = await answer.json<{ success: boolean }>();
    return new Response(success ? "Welcome" : "Try again", {
      status: success ? 200 : 403,
    });
  },
} satisfies WorkerHandler<typeof signupWorker>;
```

## Change a widget

Deploy changes a widget in place, except for its region and its account. The widget keeps its sitekey and secret.

Deploy also sets back a widget that someone changed outside Notation. If you remove an optional parameter from your code, deploy sets it back to its default.

- **A new `Region`** needs a new widget, so deploy refuses it. Declare a second widget instead, move your pages and servers to it, then remove the first one. Deploy doesn't notice if the region of a live widget differs from your code.
- **A change to `CLOUDFLARE_ACCOUNT_ID`** always fails, because a widget can't move to another account. Set it back, or deploy to another stage.

Notation can't rotate a widget's secret. Rotate it in the Cloudflare dashboard. The widget keeps its sitekey.

## Delete a widget

Deploy deletes a widget that you remove from your code, and [`notation destroy`](../../cli/destroy.md) deletes all of them. Both ask you to approve the loss of the sitekey and secret first. You can't get them back, because a new widget has other ones. Remove the widget from your pages and stop checking its tokens before you delete it.

A replace also deletes the sitekey and secret, so `--replace` fails unless you also pass `--override-loss-protection` (see [`notation deploy`](../../cli/deploy.md)).

If someone deletes a widget outside Notation, the next deploy creates a new one. Update the secret of your servers then.

## Widgets that already exist

Widgets can share a name, so deploy doesn't look for an existing widget. It creates another one, and leaves the existing widget as it is.

When a deploy stops while it creates a widget, the next deploy creates the widget again and prints a warning. The account can then have two widgets with the name. Delete the one whose sitekey isn't the `Sitekey` of your deployment.

## Reference

`turnstile.TurnstileWidget` (`cloudflare/turnstile/TurnstileWidget`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `WidgetName` | Required name of 1 to 254 characters. It doesn't have to be unique |
| `Domains` | Required list of hostnames. Cloudflare allows 10 on the Free plan and 200 on Enterprise |
| `Mode` | Required. `"managed"`, `"non-interactive"` or `"invisible"` |
| `ClearanceLevel` | The WAF challenges that a visitor can skip after solving the widget. `"no_clearance"`, `"interactive"`, `"managed"` or `"jschallenge"`. Defaults to `"no_clearance"`. Other values need a hostname in `Domains` that matches the Cloudflare zone with the WAF rules |
| `Region` | Immutable. `"world"` or `"china"`. Defaults to `"world"`. `"china"` needs Enterprise |
| `BotFightMode` | Whether malicious bots get challenges that take more computation. Defaults to `false`. Needs Enterprise |
| `EphemeralId` | Whether the token check returns an ID of the visitor's device. Defaults to `false`. Needs Enterprise |
| `Offlabel` | Whether to remove Cloudflare's branding. Defaults to `false`. Needs Enterprise |

The output `Sitekey` is the widget's public ID.

Cloudflare allows 20 widgets for an account on the Free plan.
