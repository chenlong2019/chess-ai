import { request, type Caps } from './arenaRemote.web';

export async function readAccount() {
  try {
    const { data } = await request<Caps>('/capabilities');
    return data?.authenticated && data.account ? data.account.username : null;
  } catch {
    return null;
  }
}

export async function signOutAccount() {
  try {
    await request('/session', { method: 'DELETE' });
    return true;
  } catch {
    return false;
  }
}
