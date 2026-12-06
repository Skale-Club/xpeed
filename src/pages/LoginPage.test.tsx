import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LoginPage from './LoginPage';
import { APK_URL } from '@/lib/app-update';
import { PLAY_STORE_URL } from '@/lib/distribution';

const native = vi.hoisted(() => ({ available: false, google: vi.fn(), sms: vi.fn() }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isPluginAvailable: () => native.available } }));
vi.mock('@/lib/obd/native-ble', () => ({ isNativeApp: () => true }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null, signInWithGoogle: native.google, sendPhoneCode: native.sms }) }));
vi.mock('@/lib/auth/google', () => ({ cancelPhoneChallenge: vi.fn() }));
vi.mock('@/components/auth/GoogleIdentityButton', () => ({ GoogleIdentityButton: () => null }));

beforeEach(() => { native.available = false; native.google.mockReset().mockResolvedValue(undefined); native.sms.mockReset(); });
afterEach(() => vi.unstubAllEnvs());

it('gives older APKs an update path instead of offering unavailable native login', () => {
  render(<MemoryRouter><LoginPage /></MemoryRouter>);
  expect(screen.getAllByRole('link').some((link) => link.getAttribute('href') === APK_URL)).toBe(true);
  expect(screen.queryByTestId('input-phone')).not.toBeInTheDocument();
});

it('opens Google Play when native login is unavailable in the Play app', () => {
  vi.stubEnv('VITE_ANDROID_DISTRIBUTION', 'play');
  render(<MemoryRouter><LoginPage /></MemoryRouter>);
  expect(screen.getByRole('link')).toHaveAttribute('href', PLAY_STORE_URL);
  expect(screen.queryByLabelText('Phone login')).not.toBeInTheDocument();
});

it('offers phone login when the installed APK supports Google authentication', () => {
  native.available = true;
  render(<MemoryRouter><LoginPage /></MemoryRouter>);
  expect(screen.getByTestId('input-phone')).toBeInTheDocument();
  expect(screen.getByTestId('button-send-code')).toBeDisabled();
});

it('keeps the native sign-in card short: Google first, then the phone field', () => {
  native.available = true;
  render(<MemoryRouter><LoginPage /></MemoryRouter>);
  const google = screen.getByTestId('button-google');
  const phone = screen.getByTestId('input-phone');
  expect(google.compareDocumentPosition(phone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText(/we text you a code/)).not.toBeInTheDocument();
  expect(screen.queryByText(/your Xpeed account is created/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Google receives and stores/)).not.toBeInTheDocument();
  expect(phone).not.toHaveFocus();
});

it('shows only the sign-in card inside the Companion, with no public page around it', () => {
  window.sessionStorage.setItem('xpeed.shell', 'companion');
  try {
    render(<MemoryRouter><LoginPage /></MemoryRouter>);
    expect(screen.getByTestId('shell-sign-in')).toBeInTheDocument();
    expect(screen.getByTestId('input-phone')).toBeInTheDocument();
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
  } finally {
    window.sessionStorage.removeItem('xpeed.shell');
  }
});

it('allows native Google sign-in without accepting the optional SMS disclosure', async () => {
  native.available = true;
  render(<MemoryRouter><LoginPage /></MemoryRouter>);
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(screen.getByTestId('button-send-code')).toBeDisabled();
  fireEvent.click(screen.getByTestId('button-google'));
  await waitFor(() => expect(native.google).toHaveBeenCalledExactlyOnceWith('/'));
  expect(native.sms).not.toHaveBeenCalled();
});
