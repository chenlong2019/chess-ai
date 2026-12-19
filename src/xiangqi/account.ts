import { changePassword, getCapabilities, signOut, updateAccountProfile } from './cloudApi';
import { toAccountProfile, type AccountProfile } from './account.types';
import { setRecordLibraryScope } from './recordLibrary';

export async function readAccount(): Promise<AccountProfile | null> {
  try {
    const capabilities = await getCapabilities();
    setRecordLibraryScope(capabilities.authenticated ? capabilities.scope ?? null : null);
    return capabilities.authenticated && capabilities.account ? toAccountProfile(capabilities.account) : null;
  } catch {
    return null;
  }
}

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
