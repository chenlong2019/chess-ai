import { request } from './arenaRemote.web';
import { toAccountProfile, type AccountInfo, type AccountProfile } from './account.types';
import { setRecordLibraryScope } from './recordLibrary';

export const accountOrigin = typeof location === 'undefined' ? '' : location.origin;

export async function signOutAccount() {
  try {
    await request('/session', { method: 'DELETE' });
    setRecordLibraryScope(null);
    return true;
  } catch {
    return false;
  }
}

export async function saveAccountProfile(profile: { nickname: string; avatar: string | null }): Promise<AccountProfile> {
  const { data } = await request<AccountInfo>('/account/profile', { method: 'PATCH', body: profile });
  if (!data) throw new Error('云端返回了无法识别的响应');
  return toAccountProfile(data);
}

export async function changeAccountPassword(currentPassword: string, newPassword: string): Promise<void> {
  await request<void>('/account/password', { method: 'POST', body: { currentPassword, newPassword } });
}
