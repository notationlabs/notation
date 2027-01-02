import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { awsCertificateManagerClient } from "src/resources/acm/client";
import { ElasticLoadBalancingV2Listener } from "src/resources/elastic-load-balancing-v2";
import { internalBalancer } from "../balancer";

/** Makes a certificate that is valid for a day, and that no client trusts. */
function selfSigned(domain: string) {
  const dir = mkdtempSync(join(tmpdir(), "certificate-"));
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  try {
    execFileSync(
      "openssl",
      // prettier-ignore
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", `/CN=${domain}`, "-keyout", key, "-out", cert],
      { stdio: "ignore" },
    );
    return {
      PrivateKey: readFileSync(key, "utf8"),
      CertificateBody: readFileSync(cert, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const [fallback, one, two] = ["default", "one", "two"].map((name) =>
  selfSigned(`${name}.example.com`),
);
const acm = awsCertificateManagerClient();
const imported: string[] = [];

/**
 * Imports the certificates into ACM, which Notation can't do. It is free.
 * Returns their ARNs.
 */
export async function importCertificates(prefix: string) {
  for (const { PrivateKey, CertificateBody } of [fallback!, one!, two!]) {
    const { CertificateArn } = await acm.importCertificate({
      PrivateKey: Buffer.from(PrivateKey),
      Certificate: Buffer.from(CertificateBody),
      Tags: [{ Key: "Name", Value: prefix }],
    });
    imported.push(CertificateArn!);
  }
}

/** Deletes them, once the load balancer no longer uses them. */
export async function deleteCertificates() {
  const deadline = Date.now() + 270_000;
  for (const CertificateArn of imported) {
    for (;;) {
      try {
        await acm.deleteCertificate({ CertificateArn });
        break;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await sleep(10_000);
      }
    }
  }
}

export function example(prefix: string) {
  const balancer = internalBalancer(prefix);
  const listener = new ElasticLoadBalancingV2Listener("listener", {
    config: {
      LoadBalancerArn: balancer.outputRef("LoadBalancerArn"),
      Protocol: "HTTPS",
      Port: 443,
      Certificates: [{ CertificateArn: imported[0]! }],
      DefaultActions: [
        { Type: "fixed-response", FixedResponseConfig: { StatusCode: "404" } },
      ],
    },
  });
  const ListenerArn = listener.outputRef("ListenerArn");
  return {
    dependencies: { balancer, listener },
    config: { ListenerArn, CertificateArn: imported[1]! },
    changed: { ListenerArn, CertificateArn: imported[2]! },
    refusesReplace: "would interrupt HTTPS",
    timeout: 300,
  };
}
