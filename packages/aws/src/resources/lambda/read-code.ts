import crypto from "node:crypto";
import * as nodeFs from "node:fs/promises";
import { fromProjectRoot } from "@notation/core/paths";

/**
 * Reads the archive to upload. A redelivery of the deploy reuses the params
 * that the first delivery recorded, and the file may have changed since then,
 * so the bytes must still match the recorded hash.
 */
export async function readCode(filePath: string, expectedSha256: string) {
  const code = await nodeFs.readFile(fromProjectRoot(filePath));
  const actualSha256 = crypto
    .createHash("sha256")
    .update(code)
    .digest("base64");
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `Lambda code at ${filePath} has SHA-256 ${actualSha256}, but this deploy expects ${expectedSha256}. The file changed after the deploy computed its params; start a new deploy.`,
    );
  }
  return code;
}
