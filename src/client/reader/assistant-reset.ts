// Use the device offset at the next UTC midnight, including any daylight-saving change.
export function assistantResetTime() {
  const reset = new Date();
  reset.setUTCHours(24, 0, 0, 0);
  const offset = -reset.getTimezoneOffset();
  if (!offset) return { time: "00:00", zone: "UTC" };
  const pad = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.abs(offset);
  return {
    time: `${pad(reset.getHours())}:${pad(reset.getMinutes())}`,
    zone: `UTC${offset > 0 ? "+" : "-"}${Math.floor(minutes / 60)}${minutes % 60 ? ":" + pad(minutes % 60) : ""}`,
  };
}
