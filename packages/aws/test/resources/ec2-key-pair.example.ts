import { generateKeyPairSync } from "node:crypto";

/** Returns a new public key as OpenSSH writes it. Nothing keeps its private key. */
function publicKey(comment: string): string {
  const { publicKey } = generateKeyPairSync("ed25519");
  const key = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  const parts = [Buffer.from("ssh-ed25519"), key].flatMap((part) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(part.length);
    return [length, part];
  });
  return `ssh-ed25519 ${Buffer.concat(parts).toString("base64")} ${comment}`;
}

const PublicKeyMaterial = publicKey("notation-test");

export function example(prefix: string) {
  const fixed = { KeyName: prefix, PublicKeyMaterial };
  return {
    config: { ...fixed, Tags: { Name: prefix, stage: "one" } },
    changed: { ...fixed, Tags: { Name: prefix, stage: "two" } },
    drift: { ...fixed, Tags: { Name: prefix, added: "outside" } },
  };
}
