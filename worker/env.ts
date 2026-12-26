export interface Env {
  NOTE_EVENTS?: DurableObjectNamespace<import("./annotations/live").NoteEvents>;
  ASSISTANT_QUALITY?: R2Bucket;
  ASSISTANT_QUALITY_USER?: string;
  ASSISTANT_GEMMA?: string;
  ASSISTANT_DICTATION?: string;
  AI?: Ai;
  ASSISTANT_ENABLED?: string;
  ASSISTANT_OPENAI?: string;
  ASSISTANT_OPENAI_KEY?: string;
  ASSISTANT_MODEL?: string;
  ASSISTANT_COMPACTION?: string;
  ASSISTANT_DAILY_POINTS?: string;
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
  CONNECTION_BACKUP2_ORIGIN?: string;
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
  PADDLE_LIVE_API_KEY?: string;
  PADDLE_LIVE_CLIENT_TOKEN?: string;
  PADDLE_LIVE_WEBHOOK_SECRET?: string;
  PADDLE_LIVE_OFFERS?: unknown;
  PERFORMANCE_TEST_DELAY_MS?: string;
  TRANSCRIPTION_OPENAI_KEY?: string;
  TRANSCRIPTION_LOCAL_FIXTURE?: { pdfSha256: string; musicXml: string };
}

export interface AppEnvironment {
  Bindings: Env;
  Variables: {
    verifiedSessionId?: string;
    serverTiming?: import("./performance/server-timing").RequestServerTiming;
  };
}

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}
