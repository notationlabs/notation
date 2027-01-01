# Digital Experience Monitoring

Cloudflare's Digital Experience Monitoring (DEX) measures how well the devices of your organization reach an application. Each device runs the Cloudflare One Client, which runs your tests on a schedule.

> **These resources are Untested.** Notation's tests don't run them against Cloudflare, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`digital_experience_test`](#test) | An HTTP or traceroute test | **Untested** |
| [`digital_experience_rule`](#rule) | The users and devices that a test runs on | **Untested** |

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Cloudflare DEX Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Rule

A rule is an expression that selects users and devices. Several tests can use the same rule:

```blood [infra/dex.blood]
pub fn declare_dex() needs { notation.cloudflare.Infra } {
    let finance = notation.cloudflare.digital_experience_rule(
        id: "finance",
        rule_name: "Finance team",
        description: "Laptops of the finance team",
        match_: "<expression>",
    )
}
```

`match_` can select by the user's email, groups and SAML attributes, the operating system and its version, the managed network, and the Cloudflare data center. Build the expression in the dashboard, and copy it from there.

A change to a rule probably applies to every test that uses it.

## Test

An HTTP test requests a URL. A traceroute test follows the network path to an IP address. This test requests the payroll application every 10 minutes from the devices that the rule selects:

```blood [infra/dex.blood]
let _ = notation.cloudflare.digital_experience_test(
    id: "payroll",
    test_name: "Payroll",
    description: "Is the payroll application reachable?",
    data: .{ kind: .Http, method: .Some(.GET), host: "https://payroll.example.com" },
    interval: "0h10m0s",
    enabled: true,
    targeted: true,
    target_policies: .Some([.{ id: .Output(finance.rule_id()) }]),
)
```

- **Without `target_policies`, the test runs on all supported devices.** If you remove `target_policies` from a deployed test, deploy removes its rules, so the test then runs on every device.
- `interval` is between `0h5m0s` and `1h0m0s`. Always write the hours, minutes and seconds.
- `targeted` is required, because Cloudflare documents neither its meaning nor how to remove it. This page assumes that it says whether the test has rules.
- HTTP tests don't run on iOS. Traceroute tests don't run on Linux or iOS.

If every plan shows a change to `target_policies`, Cloudflare probably returns the `name` and `default` of each rule too. Add them to your code as the plan shows them.

## Change or delete

Deploy changes every option in place. New settings can take 10 minutes to reach the devices. **`description` is required**, because Cloudflare doesn't document how to remove a description. It can be `""`.

Cloudflare doesn't document what happens to the past results of a deleted test. Deploy and [`notation destroy`](../../cli/destroy.md) treat them as lost, so they ask you to approve the delete.

Cloudflare also doesn't document what happens to a test when a rule that it uses is deleted. Remove the rule from tests that Notation doesn't manage before you delete it.

## Resources that already exist

Deploy never takes over an existing test or rule. The name of a test must be unique in the account, so Cloudflare should refuse a second one.

If a deploy stops while it creates a test or a rule, the next deploy creates it again and prints a warning. Look for a leftover in the Cloudflare dashboard, and delete it. See [Recovery](../../core/recovery.md).

## Reference

Both functions derive `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and take a required `id`, the resource ID in state, of 1 to 64 bytes. Neither resource can move to another account, so deploy refuses a change to it.

`digital_experience_rule(options: DigitalExperienceRuleOptions) -> DigitalExperienceRule` declares `cloudflare/digital-experience/DigitalExperienceRule`. `rule_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `rule_name` | Required name |
| `match_` | Required expression |
| `description` | Required description |

`digital_experience_test(options: DigitalExperienceTestOptions) -> DigitalExperienceTest` declares `cloudflare/digital-experience/DigitalExperienceTest`. `test_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `test_name` | Required name, unique in the account |
| `data` | Required. `kind` is `.Http` or `.Traceroute`, `host` is the target, and `method` is `.Some(.GET)` or unset |
| `interval` | Required time between two runs, such as `"0h10m0s"` |
| `enabled` | Required. Whether the test runs |
| `targeted` | Required boolean |
| `target_policies` | Rules that select the devices, each with an `id`, and an optional `name` and `default` |
| `description` | Required description |

An account can have 10 tests on Zero Trust Free, 30 on Standard and 50 on Enterprise.
