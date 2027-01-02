import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll } from "vitest";
import * as v from "valibot";
import { resource } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import { createError, readOne, remove } from "src/resources/ec2/shared";

// An account can have 5 VPCs in a region by default, and one is the default
// VPC. Vitest runs more test files than that at once.
const SLOTS = 3;
const dir = path.join(tmpdir(), "notation-e2e-vpcs");

/**
 * Lets only a few VPCs of this machine's tests exist at the same time. A test
 * file says how many it makes. An example calls this at its top level if its
 * test is generated, which then applies to the whole test file.
 */
export function useVpcSlot(vpcs = 1): void {
  const slots: string[] = [];
  const release = () => {
    for (const slot of slots.splice(0)) rmSync(slot, { force: true });
  };
  beforeAll(async () => {
    mkdirSync(dir, { recursive: true });
    while (slots.length < vpcs) {
      const slot = takeSlot();
      if (slot) {
        slots.push(slot);
      } else {
        // Another file can wait for the slots that this one has.
        release();
        await sleep(1_000 + Math.random() * 1_000);
      }
    }
  }, 1_200_000);
  afterAll(release);
}

function takeSlot(): string | undefined {
  for (let i = 0; i < SLOTS; i++) {
    const file = path.join(dir, String(i));
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" });
      return file;
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST") throw error;
      releaseIfStopped(file);
    }
  }
  return undefined;
}

/** Frees the slot of a test process that was killed. */
function releaseIfStopped(file: string): void {
  let pid = 0;
  try {
    pid = Number(readFileSync(file, "utf8"));
    if (pid) process.kill(pid, 0);
  } catch (error) {
    if (pid && (error as { code?: string }).code === "ESRCH") {
      rmSync(file, { force: true });
    }
  }
}

/** A network interface, which is free, as a target for a route. */
export const NetworkInterface = resource<{
  Key: { NetworkInterfaceId: string };
  CreateParams: { SubnetId: string; Name: string };
  UpdateParams: {};
  ReadResult: {};
}>({
  type: "aws/ec2/TestNetworkInterface",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  readLagsCreate: true,
})
  .defineSchema({
    NetworkInterfaceId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    SubnetId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async ({ SubnetId, Name }, context) => {
      try {
        const { NetworkInterface } = await ec2Client().createNetworkInterface({
          SubnetId,
          Description: Name,
        });
        return { NetworkInterfaceId: NetworkInterface.NetworkInterfaceId };
      } catch (error) {
        throw createError(error, context);
      }
    },
    read: async (key) => {
      await readOne("The network interface", async () => {
        const { NetworkInterfaces } =
          await ec2Client().describeNetworkInterfaces({
            NetworkInterfaceIds: [key.NetworkInterfaceId],
          });
        return NetworkInterfaces;
      });
      return key;
    },
    delete: (key) => remove(() => ec2Client().deleteNetworkInterface(key)),
  });
