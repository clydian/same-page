import { drizzle } from "drizzle-orm/d1";

import * as schema from "./auth-schema.generated";

export function createAuthDatabase(binding: D1Database) {
  return drizzle(binding, { schema });
}
