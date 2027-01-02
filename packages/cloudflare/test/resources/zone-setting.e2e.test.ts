import { afterAll, beforeAll, describe, expect } from "vitest";
import { zones } from "src/api/zones";
import { ZoneSetting } from "src/resources/zones";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./zone-setting.example";

const describeWithZone = process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID
  ? describeE2e
  : describe.skip;

describeWithZone("ZoneSetting", () => {
  const { ZoneId, SettingId } = example().config;
  const key = { zone_id: ZoneId, setting_id: SettingId };
  let before: unknown;

  beforeAll(async () => {
    before = (await zones.getSetting(key)).value;
  });

  // A zone keeps its settings, so destroy can't put the old value back.
  afterAll(async () => {
    if (before === undefined) return;
    await zones.updateSetting({ ...key, value: before });
    expect((await zones.getSetting(key)).value).toEqual(before);
  });

  testLifecycle(ZoneSetting, runPrefix, example);
});
