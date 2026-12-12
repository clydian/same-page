import { z } from "zod";

class PaddleRequestError extends Error {
  constructor(readonly status: number, readonly retryAfterSeconds?: number) { super("paddle_request_failed"); }
}

const definitiveCheckoutRejections = new Set([400, 401, 403, 404, 422]);

export function isDefinitiveCheckoutRejection(error: unknown) {
  return error instanceof PaddleRequestError && definitiveCheckoutRejections.has(error.status);
}

const rateLimit = z.object({ error: z.object({ code: z.literal("too_many_requests") }), data: z.never().optional() });

export function checkoutRetryAfter(error: unknown) {
  return error instanceof PaddleRequestError ? error.retryAfterSeconds : undefined;
}

function paddleRequest(origin: string, timeoutMs: number) {
  return async (
    path: `/${string}`, apiKey: string, body?: object, method: "GET" | "POST" | "PATCH" = body ? "POST" : "GET",
  ): Promise<unknown> => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Paddle-Version": "1" },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 429 && path === "/transactions" && method === "POST") {
      // A proxy's bare 429 is not Paddle's documented refusal to create a transaction.
      if (rateLimit.safeParse(await response.json().catch(() => null)).success) {
        const delay = response.headers.get("Retry-After") ?? "";
        const seconds = /^\d+$/.test(delay) ? Number(delay) : NaN;
        throw new PaddleRequestError(429, seconds > 0 && seconds <= 2_147_483_647 ? seconds : 60);
      }
    }
    if (!response.ok) throw new PaddleRequestError(response.status);
    return response.json();
  };
}

export const requestLive = paddleRequest("https://api.paddle.com", 3_000);
export const requestSandbox = paddleRequest("https://sandbox-api.paddle.com", 8_000);
