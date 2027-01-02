import { generateKeyPairSync } from "node:crypto";
import { IAMUser } from "src/resources/iam";

/** Makes a public key in the form that ssh-keygen writes. Discards the private one. */
function makePublicKey() {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const { n, e } = publicKey.export({ format: "jwk" });
  const parts = [
    Buffer.from("ssh-rsa"),
    Buffer.from(e!, "base64url"),
    // A zero in front, because the first bit would make the number negative.
    Buffer.concat([Buffer.from([0]), Buffer.from(n!, "base64url")]),
  ].flatMap((part) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(part.length);
    return [length, part];
  });
  return `ssh-rsa ${Buffer.concat(parts).toString("base64")} ne2e@example.com\n`;
}

export const sshPublicKey = makePublicKey();

// IAM creates only active keys, so only the change outside deploy turns it off.
export const example = (prefix: string) => {
  const user = new IAMUser("user", { config: { UserName: `${prefix}-user` } });
  const key = {
    UserName: user.outputRef("UserName"),
    SSHPublicKeyBody: sshPublicKey,
  };
  return {
    config: key,
    changed: { ...key, Status: "Active" as const },
    drift: { ...key, Status: "Inactive" as const },
  };
};
