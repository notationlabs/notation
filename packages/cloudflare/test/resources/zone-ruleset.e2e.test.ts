import { describe } from "vitest";
import { ZoneRuleset } from "src/resources/rulesets";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./zone-ruleset.example";

const describeWithZone =
  process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID &&
  process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME
    ? describeE2e
    : describe.skip;

describeWithZone("ZoneRuleset", () => {
  testLifecycle(ZoneRuleset, runPrefix, example);
});
