import type { TransportOptions } from './api';

export function sendAdmin(path: string, { method, body, headers, signal }: TransportOptions) {
  return fetch('/api/v1/admin/' + path, {
    method,
    body,
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { ...headers, 'X-XQ-Client': 'web' },
  });
}
