class PaddleRequestError extends Error {
  constructor(readonly status: number) { super("paddle_request_failed"); }
}

const definitiveCheckoutRejections = new Set([400, 401, 403, 404, 422]);

export function isDefinitiveCheckoutRejection(error: unknown) {
  return error instanceof PaddleRequestError && definitiveCheckoutRejections.has(error.status);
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
    if (!response.ok) throw new PaddleRequestError(response.status);
    return response.json();
  };
}

export const requestLive = paddleRequest("https://api.paddle.com", 3_000);
export const requestSandbox = paddleRequest("https://sandbox-api.paddle.com", 8_000);
