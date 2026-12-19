import { fetch } from 'expo/fetch';
import { cloudOrigin } from '../xiangqi/cloudApi';
import type { TransportOptions } from './api';

// The native admin route never uses the player's cookie jar or follows a redirect.
export function sendAdmin(path: string, { accessToken, headers, ...options }: TransportOptions) {
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(cloudOrigin) || new URL(cloudOrigin).origin !== cloudOrigin)
    throw Error('Invalid administrator origin');
  return fetch(`${cloudOrigin}/api/v1/admin/${path}`, {
    ...options,
    redirect: 'error',
    credentials: 'omit',
    headers: {
      ...headers,
      Origin: cloudOrigin,
      'X-XQ-Client': 'native-admin',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
  });
}
