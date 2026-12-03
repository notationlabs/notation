/** `/accounts/{account_id}/r2/buckets/{bucket_name}` */
export const bucketPath = (accountId: string, bucketName: string) =>
  `/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucketName)}`;

/** The headers that every call sends. */
export const headers = (jurisdiction: string | undefined) => ({
  "cf-r2-jurisdiction": jurisdiction,
});

export const notFound10006 = {
  tag: "10006 not found",
  matchers: [{ code: 10006, status: 404 }],
} as const;
