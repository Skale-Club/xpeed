import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { PhoneSignIn } from './PhoneSignIn';

const h = vi.hoisted(() => ({ send: vi.fn(), verify: vi.fn(), cancel: vi.fn(), done: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ sendPhoneCode: h.send, verifyPhoneCode: h.verify }) }));
vi.mock('@/lib/auth/google', () => ({ cancelPhoneChallenge: h.cancel }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (_key: string, fallback: string) => fallback,
  i18n: { resolvedLanguage: 'en' },
}) }));
beforeEach(() => { h.send.mockReset().mockResolvedValue(undefined); h.verify.mockReset(); h.done.mockReset(); h.cancel.mockReset(); });
afterEach(cleanup);
function mount() {
  render(<MemoryRouter><PhoneSignIn onSignedIn={h.done} /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '2015550123' } });
}
function consentAndSend() {
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.submit(screen.getByTestId('signin-phone'));
}

it('hides the Google phone notice until a number is typed', () => {
  render(<MemoryRouter><PhoneSignIn onSignedIn={h.done} /></MemoryRouter>);
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(screen.queryByText(/Google receives and stores/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
  fireEvent.submit(screen.getByTestId('signin-phone'));
  expect(h.send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '2015550123' } });
  expect(screen.getByRole('checkbox')).not.toBeChecked();
});

it('shows the Google phone notice and does not send any SMS before opt-in, even on form submit', async () => {
  mount();
  const checkbox = screen.getByRole('checkbox', { name: 'I agree to send my phone number to Google for these purposes.' });
  expect(checkbox).not.toBeChecked();
  expect(checkbox).toHaveAccessibleDescription(/Google receives and stores your phone number/);
  expect(screen.getByRole('link', { name: 'Xpeed Privacy Policy' })).toHaveAttribute('href', '/privacy');
  expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
  fireEvent.submit(screen.getByTestId('signin-phone'));
  expect(h.send).not.toHaveBeenCalled();

  consentAndSend();
  expect(await screen.findByLabelText('6-digit code')).toBeInTheDocument();
  expect(h.send).toHaveBeenCalledExactlyOnceWith('+12015550123');
});

it('requires a fresh opt-in after an edit or switching away from the verification step', async () => {
  mount();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '2015550124' } });
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
  consentAndSend();
  await screen.findByLabelText('6-digit code');
  fireEvent.click(screen.getByRole('button', { name: 'Use another number' }));
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(h.cancel).toHaveBeenCalledTimes(1);
});

it('keeps consent for a retry of the same number after an SMS error', async () => {
  h.send.mockRejectedValueOnce({ code: 'auth/network-request-failed' });
  mount();
  consentAndSend();
  expect(await screen.findByTestId('signin-error')).toBeInTheDocument();
  expect(screen.getByRole('checkbox')).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
  await screen.findByLabelText('6-digit code');
  expect(h.send).toHaveBeenCalledTimes(2);
});

it('submits a full OTP once when auto-submit and Enter happen together', async () => {
  let resolve!: () => void;
  h.verify.mockReturnValue(new Promise<void>((done) => { resolve = done; }));
  mount();
  consentAndSend();
  const input = await screen.findByLabelText('6-digit code');
  fireEvent.change(input, { target: { value: '123456' } });
  fireEvent.submit(screen.getByTestId('signin-code'));
  expect(h.verify).toHaveBeenCalledExactlyOnceWith('+12015550123', '123456');
  await act(async () => resolve());
  expect(h.done).toHaveBeenCalledTimes(1);
});
it('shows Google code-expiration errors and lets the user try again', async () => {
  h.verify.mockRejectedValue({ code: 'auth/code-expired' });
  mount();
  consentAndSend();
  fireEvent.change(await screen.findByLabelText('6-digit code'), { target: { value: '123456' } });
  expect(await screen.findByText('Wrong or expired code. Check the SMS or ask for a new one.')).toBeInTheDocument();
  expect(screen.getByLabelText('6-digit code')).toHaveValue('');
  expect(h.done).not.toHaveBeenCalled();
});
it('prevents duplicate SMS requests while a send is pending', async () => {
  h.send.mockReturnValue(new Promise(() => {}));
  mount();
  consentAndSend();
  fireEvent.submit(screen.getByTestId('signin-phone'));
  await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
});
