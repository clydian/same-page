export interface Env {
  ASSETS: Fetcher;
  FRONTEND_RELEASES?: R2Bucket;
  RELEASE_CHANNELS_ENABLED?: string;
  DB: D1Database;
  SCORES_BUCKET: R2Bucket;
  ANDROID_RELEASES?: R2Bucket;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  CONNECTIONS_ENABLED?: string;
  CONNECTION_BACKUP_ORIGIN?: string;
  // Request-local public entry routing; never read from a forwarding header.
  CONNECTION_PRIMARY_ORIGIN?: string;
  RESEND_API_KEY_SAMEPAGE: string;
  AUTH_EMAIL_FROM: string;
  INVITE_SECRET: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  PADDLE_SANDBOX_API_KEY?: string;
  PADDLE_SANDBOX_CLIENT_TOKEN?: string;
  PADDLE_SANDBOX_WEBHOOK_SECRET?: string;
  PADDLE_SANDBOX_GO_PRICE_ID?: string;
  PADDLE_SANDBOX_PLUS_PRICE_ID?: string;
  PADDLE_SANDBOX_PRO_PRICE_ID?: string;
  PADDLE_LIVE_GO_BETA_ENABLED?: string;
  PADDLE_LIVE_GO_BETA_OWNER_USER_ID?: string;
  PADDLE_LIVE_GO_BETA_DRIVE_ID?: string;
  PADDLE_LIVE_GO_BETA_API_KEY?: string;
  PADDLE_LIVE_GO_BETA_CLIENT_TOKEN?: string;
  PADDLE_LIVE_GO_BETA_WEBHOOK_SECRET?: string;
  PADDLE_LIVE_GO_BETA_PRICE_ID?: string;
  PADDLE_LIVE_GO_BETA_DISCOUNT_ID?: string;
  PADDLE_LIVE_GO_BETA_CURRENCY?: string;
  PADDLE_LIVE_GO_BETA_UNIT_AMOUNT?: string;
  PADDLE_LIVE_GO_BETA_TAX_MODE?: string;
  PERFORMANCE_TEST_DELAY_MS?: string;
}

export interface AppEnvironment {
  Bindings: Env;
  Variables: {
    serverTiming?: import("./performance/server-timing").RequestServerTiming;
  };
}

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}
