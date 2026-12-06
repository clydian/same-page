export async function verifyPaddleSignature(raw: ArrayBuffer, header: string, secret: string, now = Date.now()) {
  const parts = header.split(";").map(part => part.trim());
  const timestamps = parts.filter(part => part.startsWith("ts="));
  if (timestamps.length !== 1 || !/^ts=\d{10}$/.test(timestamps[0])) return false;
  const timestamp = timestamps[0].slice(3);
  if (Math.abs(Math.floor(now / 1_000) - Number(timestamp)) > 5) return false;
  const signatures = parts.filter(part => /^h1=[a-f\d]{64}$/i.test(part));
  if (signatures.length === 0) return false;
  const encoder = new TextEncoder();
  const prefix = encoder.encode(`${timestamp}:`);
  const payload = new Uint8Array(prefix.length + raw.byteLength);
  payload.set(prefix);
  payload.set(new Uint8Array(raw), prefix.length);
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  for (const signature of signatures) {
    const bytes = Uint8Array.from(signature.slice(3).match(/../g)!, hex => Number.parseInt(hex, 16));
    if (await crypto.subtle.verify("HMAC", key, bytes, payload)) return true;
  }
  return false;
}
