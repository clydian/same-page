import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { AppRoutes } from '../app';
import { authClient } from '../auth/auth-client';
import { effectiveCapabilities, emptyPermissions } from '../../shared/drive-permissions';
import { localDatabase } from '../platform/local-database';
import { activateAuthenticatedLocalOwner } from '../platform/local-workspace';
import { readLastDrive } from '../score-library/last-drive';

vi.mock('../auth/auth-client', () => ({ authClient: { useSession: vi.fn(), signOut: vi.fn(), signIn: { email: vi.fn(), social: vi.fn() } } }));
it('switching from A to B should not make system back reopen A', async () => {
  await localDatabase.open();
  await activateAuthenticatedLocalOwner('singer');
  vi.mocked(authClient.useSession).mockReturnValue({ data: { user: { id: 'singer', email: 'singer@example.test' }, session: { id: 'session' } }, isPending: false } as ReturnType<typeof authClient.useSession>);
  const choir = (id: string) => ({ id, name: id === 'a' ? '爱情' : 'PPOE', guestAdmissionMode: 'invite' });
  let finishOpeningB!: () => void;
  const openingB = new Promise<void>(resolve => { finishOpeningB = resolve; });
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === '/api/choirs') return Response.json({ memberships: ['a','b'].map(id => ({ id: 'm-'+id, displayName: '歌者', isOwner: true, choir: choir(id) })) });
    if (path === '/api/choirs/b/bootstrap') await openingB;
    if (path.endsWith('/bootstrap')) return Response.json({ choir: choir(path.split('/')[3]), scores: [], storage: { usedBytes: 0, limitBytes: 1000 }, permissions: { access: 'membership', capabilities: effectiveCapabilities(true, emptyPermissions(), emptyPermissions()) } });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', fetch);
  const router = createMemoryRouter([{ path: '*', element: <AppRoutes /> }], { initialEntries: ['/privacy', '/choirs/a'], initialIndex: 1 });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(readLastDrive('singer')).toBe('a'));
  fireEvent.click(await screen.findByRole('link', { name: '首页' }));
  fireEvent.click(await screen.findByRole('button', { name: /^切换云盘/ }));
  fireEvent.click(await screen.findByRole('link', { name: /PPOE.*拥有者/ }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/choirs/b/drives'));
  expect(router.state.historyAction).toBe('REPLACE');
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/choirs/b/bootstrap', expect.anything()));
  expect(readLastDrive('singer')).toBe('a');
  try {
    await act(() => router.navigate(-1));
    expect(await screen.findByRole('link', { name: /PPOE.*拥有者/ })).toHaveAttribute('href', '/choirs/b');
    expect(router.state.location.pathname).toBe('/drives');
  } finally {
    await act(async () => finishOpeningB());
  }
});
