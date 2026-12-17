import { z } from "zod";

export const drivePaidPlans = {
  go: { name: "Go", annualCny: 99, storageGb: 5, members: 25 },
  plus: { name: "Plus", annualCny: 399, storageGb: 25, members: 100 },
  pro: { name: "Pro", annualCny: 399, storageGb: 50, members: 100 },
} as const;

export const goRegionalPricing = {
  model: "go-country-v1",
  base: { currency: "USD", amount: "1900" },
  china: { country: "CN", currency: "CNY", amount: "9900" },
  taxMode: "external",
} as const;

export const plusRegionalPricing = {
  model: "plus-country-v1",
  base: { currency: "USD", amount: "7900" },
  china: { country: "CN", currency: "CNY", amount: "39900" },
  taxMode: "external",
} as const;

export const regionalPricingByModel = {
  [goRegionalPricing.model]: goRegionalPricing,
  [plusRegionalPricing.model]: plusRegionalPricing,
};
const regionalPricingModel = z.enum([goRegionalPricing.model, plusRegionalPricing.model]);
export type RegionalPricingModel = z.infer<typeof regionalPricingModel>;

const positiveAmount = z.string().regex(/^[1-9][0-9]{0,11}$/);
export const regionalPriceSchema = z.strictObject({
  base: z.strictObject({ currency: z.literal("USD"), amount: positiveAmount }),
  china: z.strictObject({ country: z.literal("CN"), currency: z.literal("CNY"), amount: positiveAmount }),
});
export type RegionalPrice = z.infer<typeof regionalPriceSchema>;
export const offerVersionSchema = z.string().min(1).max(160);

export const drivePaidPlanIds = ["go", "plus", "pro"] as const;
export const goPurchaseTermsVersion = "go-annual-v1";
export const goOneTimeTermsVersion = "go-one-year-v1";
export const plusOneTimeTermsVersion = "plus-one-year-v1";
export const plusBillingVersion = "plus-v1";
export const catalogBillingVersion = "catalog-v1";

export function checkoutTermsVersion(plan: typeof drivePaidPlanIds[number], oneTime: boolean) {
  if (plan === "go") return oneTime ? goOneTimeTermsVersion : goPurchaseTermsVersion;
  if (plan === "plus" && oneTime) return plusOneTimeTermsVersion;
}

export const pricingMarketSchema = z.object({
  market: z.enum(["china", "international"]),
  catalog: z.object({
    version: z.string(),
    go: regionalPriceSchema.optional(),
    plus: regionalPriceSchema.optional(),
  }).nullable().optional(),
});

export const sandboxUpgradeSchema = z.object({
  state: z.enum(["eligible", "creating", "ready", "active", "review"]),
  selected: z.enum(drivePaidPlanIds).optional(),
  offers: z.array(z.enum(drivePaidPlanIds)),
});

export const driveBillingSchema = z.object({
  plan: z.enum(drivePaidPlanIds).optional(),
  checkoutPending: z.literal(true).optional(),
  status: z.enum(["available", "ready", "confirming", "processing", "active", "canceling", "past_due", "paused", "unpaid"]),
  expiresAt: z.number().optional(),
  scheduledPlusAt: z.number().optional(),
  canManage: z.boolean(),
  offers: z.array(z.object({
    plan: z.enum(drivePaidPlanIds),
    currency: z.string().regex(/^[A-Z]{3}$/),
    amount: positiveAmount,
    taxMode: z.enum(["internal", "external"]),
    pricingModel: regionalPricingModel.optional(),
    pricing: regionalPriceSchema.optional(),
    offerVersion: offerVersionSchema.optional(),
    oneTime: z.literal(true).optional(),
    startsAt: z.number().optional(),
    limits: z.object({ storageGb: z.number(), members: z.number() }).optional(),
  })),
});

export const paddlePortalSchema = z.object({
  url: z.url().refine(value => {
    const url = new URL(value);
    return ["https://buyer-portal.paddle.com", "https://customer-portal.paddle.com"].includes(url.origin) &&
      !url.username && !url.password && !url.searchParams.has("token");
  }),
});

export const paddleInvoiceSchema = z.object({ url: z.url().refine(value => {
  const url = new URL(value);
  return url.origin === "https://paddle-production-invoice-service-pdfs.s3.amazonaws.com" &&
    !url.username && !url.password && url.pathname.startsWith("/invoices/");
}) });

export const accountBillingSchema = z.object({
  subscriptions: z.array(z.object({
    id: z.uuid(),
    plan: z.enum(drivePaidPlanIds),
    createdAt: z.number(),
    action: z.enum(["portal", "cancel", "invoice", "receipt", "pending"]),
    driveName: z.string().nullable(),
  })),
});
