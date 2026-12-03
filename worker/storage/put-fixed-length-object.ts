export async function putFixedLengthObject(
  bucket: R2Bucket,
  key: string,
  body: ReadableStream<Uint8Array>,
  size: number,
  httpMetadata?: R2HTTPMetadata,
) {
  const fixed = new FixedLengthStream(size);
  const abort = new AbortController();
  // Wait for both sides before the caller publishes or cleans up the reservation.
  const [sent, stored] = await Promise.allSettled([
    body.pipeTo(fixed.writable, { signal: abort.signal }),
    bucket.put(key, fixed.readable, httpMetadata && { httpMetadata }).catch(error => {
      abort.abort();
      throw error;
    }),
  ]);
  // Input validation may fail both the pipe and the bucket write.
  if (sent.status === "rejected") throw sent.reason;
  if (stored.status === "rejected") throw stored.reason;
  return stored.value;
}
