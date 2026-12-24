import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { connectionOrigins } from "../connection/config";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { emailOTP } from "better-auth/plugins";

import { PASSWORD_POLICY } from "../../src/shared/auth";
import { sourceLocale, type AppLocale } from "../../src/i18n/locales";
import { createAuthDatabase } from "../db/auth-database";
import * as schema from "../db/auth-schema.generated";
import { sendAuthOtp } from "../email/send-otp";
import type { Env, WaitUntilContext } from "../env";
import {
  consumeRateLimit,
  hashRateLimitIdentity,
} from "../security/rate-limit";
import { createSocialProviderOptions } from "./social-providers";
import {
  AUTH_OTP_CLIENT_MAX,
  AUTH_OTP_WINDOW_SECONDS,
} from "./otp-delivery-rate-limit";

export function createAuth(env: Env, executionContext: WaitUntilContext, locale: AppLocale = sourceLocale) {
  const database = createAuthDatabase(env.DB);

  return betterAuth({
    appName: "Same Page",
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: connectionOrigins(env) ?? [env.BETTER_AUTH_URL],
    disabledPaths: [
      "/account-info",
      "/get-access-token",
      "/link-social",
      "/list-accounts",
      "/refresh-token",
      "/unlink-account",
    ],
    database: drizzleAdapter(database, {
      provider: "sqlite",
      schema,
    }),
    session: {
      expiresIn: 180 * 24 * 60 * 60,
      // Every authenticated online request starts a new 180-day idle window.
      updateAge: 0,
    },
    account: {
      encryptOAuthTokens: true,
    },
    databaseHooks: {
      session: {
        create: {
          async before(session) {
            const expired = await env.DB.prepare("SELECT user_id FROM user_lifecycle WHERE user_id = ? AND expires_at <= ?")
              .bind(session.userId, Date.now()).first();
            if (expired) return false;
          },
          async after(session, context) {
            const method = context?.path === "/sign-in/email" ? "credential"
              : context?.path?.startsWith("/callback/") ? context.params?.id
              : context?.path === "/sign-in/social" ? context.body?.provider : null;
            if (method === "credential" || method === "google") {
              await env.DB.prepare("INSERT INTO session_auth_methods (session_id, method) VALUES (?, ?)")
                .bind(session.id, method).run();
            }
          },
        },
      },
      account: {
        create: {
          async before(account) {
            return { data: { ...account, idToken: null } };
          },
        },
        update: {
          async before(account) {
            return { data: { ...account, idToken: null } };
          },
        },
      },
    },
    onAPIError: {
      errorURL: "/login?oauth=error",
    },
    socialProviders: createSocialProviderOptions(env),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: PASSWORD_POLICY.minLength,
      maxPasswordLength: PASSWORD_POLICY.maxLength,
      revokeSessionsOnPasswordReset: true,
    },
    logger: {
      disabled: true,
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 10,
      // A room full of singers shares one IP. Keep unrelated auth endpoints strict.
      customRules: {
        "/get-session": { window: 60, max: 600 },
        "/sign-in/email": { window: 60, max: 120 },
        "/sign-in/social": { window: 60, max: 120 },
        "/callback/google": { window: 60, max: 120 },
        "/email-otp/send-verification-otp": { window: AUTH_OTP_WINDOW_SECONDS, max: AUTH_OTP_CLIENT_MAX },
        "/email-otp/request-password-reset": { window: AUTH_OTP_WINDOW_SECONDS, max: AUTH_OTP_CLIENT_MAX },
        "/sign-in/email-otp": { window: AUTH_OTP_WINDOW_SECONDS, max: AUTH_OTP_CLIENT_MAX * 3 },
        "/email-otp/reset-password": { window: AUTH_OTP_WINDOW_SECONDS, max: AUTH_OTP_CLIENT_MAX * 3 },
      },
      customStorage: {
        async consume(key, rule) {
          const protectedKey = await hashRateLimitIdentity(
            `auth:${key}`,
            env.INVITE_SECRET,
          );
          const result = await consumeRateLimit(env.DB, protectedKey, {
            maxAttempts: rule.max,
            windowMs: rule.window * 1000,
          });
          return {
            allowed: result.allowed,
            retryAfter: result.allowed ? null : result.retryAfterSeconds,
          };
        },
      },
    },
    hooks: {
      // Keep the original password burst limit per mailbox on the shared network.
      // Use Better Auth's parsed body so form and JSON logins follow the same rule.
      before: createAuthMiddleware(async ctx => {
        if (ctx.path !== "/sign-in/email" || typeof ctx.body?.email !== "string") return;
        const ip = ctx.headers?.get("CF-Connecting-IP") ?? "local-development";
        const key = await hashRateLimitIdentity(
          `password:${ip}:${ctx.body.email.trim().toLowerCase()}`, env.INVITE_SECRET,
        );
        const limit = await consumeRateLimit(env.DB, key, { maxAttempts: 3, windowMs: 10_000 });
        if (!limit.allowed) throw new APIError("TOO_MANY_REQUESTS", { message: "Too many attempts" },
          { "Retry-After": String(limit.retryAfterSeconds) });
      }),
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },
    plugins: [
      emailOTP({
        expiresIn: 600,
        allowedAttempts: 3,
        rateLimit: {
          window: AUTH_OTP_WINDOW_SECONDS,
          max: 10,
        },
        storeOTP: "hashed",
        disableSignUp: false,
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== "sign-in" && type !== "forget-password") {
            throw new Error("Unsupported OTP type");
          }

          executionContext.waitUntil(
            sendAuthOtp(
              env,
              email,
              otp,
              type === "sign-in" ? "registration" : type,
              locale,
            ),
          );
        },
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
