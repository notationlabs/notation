import crypto from "node:crypto";
import { decideSource } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { sources } from "src/resources";
import vectors from "../../../blood/packages/cli/track.json";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trackRevision } from "src/track";

const scope = { app: "shop", stage: "prod", id: "stripe-key" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("trackRevision", () => {
  it("hashes a value once for the process", async () => {
    vi.stubEnv("NOTATION_TRACK_KEY", "track-key");
    const createHmac = vi.spyOn(crypto, "createHmac");

    const first = trackRevision("hmac", scope, "sk_cache_1");
    const second = trackRevision("hmac", scope, "sk_cache_1");

    expect(second).toBe(first);
    await first;
    expect(createHmac).toHaveBeenCalledTimes(1);
  });

  it("hashes again when the track key changes", async () => {
    vi.stubEnv("NOTATION_TRACK_KEY", "track-key");
    const first = await trackRevision("hmac", scope, "sk_cache_2");
    vi.stubEnv("NOTATION_TRACK_KEY", "another-key");

    await expect(trackRevision("hmac", scope, "sk_cache_2")).resolves.not.toBe(
      first,
    );
  });

  it("drops a hash that failed, so the next call hashes again", async () => {
    vi.stubEnv("NOTATION_TRACK_KEY", "track-key");
    vi.spyOn(crypto, "createHmac").mockImplementationOnce(() => {
      throw new Error("hash failed");
    });

    await expect(trackRevision("hmac", scope, "sk_cache_3")).rejects.toThrow(
      "hash failed",
    );
    await expect(trackRevision("hmac", scope, "sk_cache_3")).resolves.toMatch(
      /^hmac:[0-9a-f]{64}$/,
    );
  });
});

it("agrees with Blood on tracked revisions and marker versions", async () => {
  vi.stubEnv("NOTATION_TRACK_KEY", vectors.key);
  for (const { params, revision, previousVersion, version } of vectors.cases) {
    const track = params.track as "hmac" | "scrypt";
    const { resources } = await collectResourceGraph(() => {
      new sources.Env(vectors.id, { config: { ...params, track } });
    });
    const actual = await trackRevision(track, vectors, vectors.value);
    expect(actual).toBe(revision);
    const source = resources[0] as InstanceType<typeof sources.Env>;
    const change = decideSource(source, undefined, params, { revision });
    expect(change.output).toMatchObject({
      value: { $credential: { resource: vectors.qualifiedId, version } },
    });
    source.useId(vectors.id);
    const previous = decideSource(source, undefined, params, { revision });
    expect(previous.output).toMatchObject({
      value: {
        $credential: { resource: vectors.id, version: previousVersion },
      },
    });
  }
});
