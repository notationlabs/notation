import { execFileSync } from "node:child_process";

/** A certificate that is valid for a day. Nothing keeps its private key. */
const certificate = execFileSync(
  "openssl",
  // prettier-ignore
  ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=ne2e.example.com", "-keyout", "/dev/null"],
  { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
).replace(/-----.*-----|\s/g, "");

const metadata = (signIn: string) => `<?xml version="1.0" encoding="UTF-8"?>
<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://ne2e.example.com/saml">
  <IDPSSODescriptor WantAuthnRequestsSigned="false" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <KeyDescriptor use="signing">
      <KeyInfo xmlns="http://www.w3.org/2000/09/xmldsig#">
        <X509Data><X509Certificate>${certificate}</X509Certificate></X509Data>
      </KeyInfo>
    </KeyDescriptor>
    <NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</NameIDFormat>
    <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://ne2e.example.com/${signIn}"/>
  </IDPSSODescriptor>
</EntityDescriptor>
`;

// No role trusts the provider.
export const example = (prefix: string) => {
  const config = {
    Name: `${prefix}-saml`,
    SAMLMetadataDocument: metadata("one"),
    Tags: { run: prefix, stage: "one" } as Record<string, string>,
  };
  return {
    config,
    changed: {
      ...config,
      SAMLMetadataDocument: metadata("two"),
      Tags: { run: prefix },
    },
    drift: {
      ...config,
      SAMLMetadataDocument: metadata("three"),
      Tags: { run: prefix, added: "outside" },
    },
  };
};
