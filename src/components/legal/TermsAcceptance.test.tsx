import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '@/lib/i18n';
import { TermsAcceptance } from './TermsAcceptance';
import { TERMS_VERSION } from '../../../shared/play-policy';

const state = vi.hoisted(() => ({ user: null as { id: string } | null, request: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock('@/lib/play-policy-client', () => ({ playPolicyRequest: state.request }));
const renderPrompt = () => render(<MemoryRouter><TermsAcceptance /></MemoryRouter>);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  state.user = { id: 'account' };
  state.request.mockReset();
});
afterEach(cleanup);

it('checks consent on sign-in and records it only after the user explicitly agrees', async () => {
  state.request
    .mockResolvedValueOnce({ accepted: false, version: TERMS_VERSION })
    .mockResolvedValueOnce({ accepted: true, version: TERMS_VERSION });
  renderPrompt();
  const submit = await screen.findByRole('button', { name: 'I accept the Terms of Use' });
  expect(screen.getByRole('link', { name: 'Terms of Use' })).toHaveAttribute('href', '/terms');
  expect(state.request).toHaveBeenCalledTimes(1);
  fireEvent.click(submit);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'I accept the Terms of Use' })).not.toBeInTheDocument());
  expect(state.request).toHaveBeenNthCalledWith(2, 'terms-acceptance', {
    method: 'POST', authenticated: true, body: { version: TERMS_VERSION },
  });
});

it('does not query consent for signed-out visitors', () => {
  state.user = null;
  renderPrompt();
  expect(state.request).not.toHaveBeenCalled();
});
