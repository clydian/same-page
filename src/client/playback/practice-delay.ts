export const latencyStepMs = 10;

export function numericPracticeDelay(value: unknown, limit: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(-limit, Math.min(limit, Math.round(value)));
}
