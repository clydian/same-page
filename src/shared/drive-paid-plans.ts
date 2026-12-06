import { z } from "zod";

export const drivePaidPlans = {
  go: { name: "Go", annualCny: 99, storageGb: 5, members: 25 },
  plus: { name: "Plus", annualCny: 199, storageGb: 20, members: 50 },
  pro: { name: "Pro", annualCny: 399, storageGb: 50, members: 100 },
} as const;

export const drivePaidPlanIds = ["go", "plus", "pro"] as const;

export const sandboxUpgradeSchema = z.object({
  state: z.enum(["eligible", "creating", "ready", "active", "review"]),
  selected: z.enum(drivePaidPlanIds).optional(),
  offers: z.array(z.enum(drivePaidPlanIds)),
});

export const liveGoBetaSchema = z.enum(["eligible", "creating", "ready", "active", "review"]);
