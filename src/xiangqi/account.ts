import { changePassword, cloudOrigin, signOut, updateAccountProfile } from './cloudApi';
import { toAccountProfile, type AccountProfile } from './account.types';
import { setRecordLibraryScope } from './recordLibrary';

export const accountOrigin = cloudOrigin;

export async function signOutAccount(): Promise<boolean> {
  try {
    await signOut();
    setRecordLibraryScope(null);
    return true;
  } catch {
    return false;
  }
}

export async function saveAccountProfile(profile: { nickname: string; avatar: string | null }): Promise<AccountProfile> {
  return toAccountProfile(await updateAccountProfile(profile));
}

export async function changeAccountPassword(currentPassword: string, newPassword: string): Promise<void> {
  await changePassword(currentPassword, newPassword);
}
