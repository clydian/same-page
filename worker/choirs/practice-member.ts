import type { Context } from 'hono';
import { AuthorizationError } from '../auth/authorization';
import { resolveContextPrincipal } from '../auth/context-principal';
import type { AppEnvironment } from '../env';
import { readPermissionMember } from '../permissions/access';

export async function readPracticeMember(context: Context<AppEnvironment>, choirId: string, ownerHeader: 'optional' | 'required') {
  const principal = await resolveContextPrincipal(context);
  const member = await readPermissionMember(context.env.DB, principal, choirId, { excludePreview: true });
  // Older readers omit the owner header. Writes and receipt checks require it.
  const expected = context.req.header('x-same-page-owner-user-id');
  if ((ownerHeader === 'required' || expected) && expected !== member.userId) throw new AuthorizationError();
  return member;
}
