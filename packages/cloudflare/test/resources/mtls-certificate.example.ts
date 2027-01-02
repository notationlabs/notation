import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Makes a client certificate that is valid for a day, and that no server trusts. */
function selfSigned(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "certificate-"));
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  try {
    execFileSync(
      "openssl",
      // prettier-ignore
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", `/CN=${name}.example.com`,
        "-addext", "basicConstraints=critical,CA:FALSE",
        "-keyout", key, "-out", cert],
      { stdio: "ignore" },
    );
    return {
      Certificates: readFileSync(cert, "utf8"),
      PrivateKey: readFileSync(key, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const one = selfSigned("one");
const two = selfSigned("two");

export const example = (prefix: string) => {
  const config = { Ca: false, MtlsCertificateName: prefix, ...one };
  return {
    config,
    changed: { ...config, ...two },
    refusesReplace: "would delete its certificate and its private key",
  };
};
