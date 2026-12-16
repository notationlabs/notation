import { randomBytes } from "node:crypto";

export function randomKey({ bytes }: { bytes: number }) {
  if (!Number.isSafeInteger(bytes) || bytes < 16) {
    throw new Error("A random key requires at least 16 whole bytes");
  }

  return () => randomBytes(bytes).toString("hex");
}
