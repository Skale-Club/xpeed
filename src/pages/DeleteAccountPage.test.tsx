import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DeleteAccountPage from './DeleteAccountPage';

const auth = vi.hoisted(() => ({ user: null as { id: string } | null, loading: false }));
const request = vi.hoisted(() => vi.fn());
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/lib/account-deletion', async (load) => ({
  ...await load<typeof import('@/lib/account-deletion')>(), requestAccountDeletion: request,
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); auth.user = null; });
const open = () => render(<MemoryRouter><DeleteAccountPage /></MemoryRouter>);

it('shows support and the right sign-in continuation to a signed-out visitor', () => {
  open();
  expect(screen.getByRole('heading', { name: 'Delete your Xpeed account' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Sign in to request deletion' })).toHaveAttribute('href', '/login?next=%2Fdelete-account');
  expect(screen.getByRole('link', { name: 'support@xpeed.skale.club' })).toHaveAttribute('href', 'mailto:support@xpeed.skale.club');
  expect(screen.queryByRole('button', { name: 'Request account deletion' })).toBeNull();
});

it('requires explicit confirmation and displays the returned receipt', async () => {
  auth.user = { id: 'current' };
  request.mockResolvedValue('fake-receipt');
  open();
  const submit = screen.getByRole('button', { name: 'Request account deletion' });
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(submit);
  expect(await screen.findByText('fake-receipt')).toBeVisible();
  expect(request).toHaveBeenCalledTimes(1);
});
