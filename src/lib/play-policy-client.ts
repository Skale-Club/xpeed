import { getAccessToken } from '@/lib/auth/google';
import { publicAppUrl } from '@/lib/trips';

export async function playPolicyRequest<T>(
  resource: 'terms-acceptance' | 'content-reports',
  options: { method?: 'GET' | 'POST' | 'PATCH'; body?: object; authenticated: boolean; signal?: AbortSignal },
): Promise<T> {
  const token = options.authenticated ? await getAccessToken() : null;
  if (options.authenticated && !token) throw new Error('unauthorized');
  const response = await fetch(`${publicAppUrl()}/api/${resource}`, {
    method: options.method ?? 'GET',
    credentials: 'omit',
    cache: 'no-store',
    signal: options.signal,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  });
  if (!response.ok) throw new Error(response.status === 429 ? 'too_many_requests' : 'unavailable');
  return response.json();
}

