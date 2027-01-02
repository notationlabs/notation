// The private key of this P-256 key was never stored.
const EncodedKey = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEOGYMdAkigyqOvbrb77cLhvUF3Z2X
X6yUO5tsEHafKIhY6giVMTa8qGzN9a2/d7b2ELzsM3r2uPx+BIZTIeRsRA==
-----END PUBLIC KEY-----
`;

export function example(prefix: string) {
  const key = {
    CallerReference: prefix,
    Name: `${prefix}-key`,
    EncodedKey,
  };
  return {
    config: { ...key, Comment: "created" },
    drift: { ...key, Comment: "drifted" },
    // Leaves out the comment, which clears it.
    changed: key,
  };
}
