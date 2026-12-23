// For routes that can validate the response from metadata alone. GET must
// take both headers and body from one read, even when the key is mutable.
export async function readResponseObject(request: Request, bucket: R2Bucket | undefined, key: string) {
  if (request.method === "HEAD") {
    return { object: await bucket?.head(key) ?? null, body: null };
  }
  const object = await bucket?.get(key) ?? null;
  return { object, body: object?.body ?? null };
}
