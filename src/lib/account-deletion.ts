import { getAccessToken } from '@/lib/auth/google';
import { publicAppUrl } from '@/lib/trips';

export const DELETE_ACCOUNT_PATH = '/delete-account';
export const ACCOUNT_DELETION_SUPPORT = 'support@xpeed.skale.club';

export async function requestAccountDeletion() {
  const token = await getAccessToken();
  if (!token) throw new Error('Sign-in required');
  const response = await fetch(`${publicAppUrl()}/api/account/deletion`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmation: 'delete-xpeed-account' }),
    credentials: 'omit',
    cache: 'no-store',
  });
  if (response.status !== 202) throw new Error('Account deletion request unavailable');
  const receipt = await response.json();
  if (typeof receipt?.id !== 'string' || !['pending', 'storage_pending', 'complete'].includes(receipt.status)) {
    throw new Error('Invalid account deletion receipt');
  }
  return receipt.id as string;
}
