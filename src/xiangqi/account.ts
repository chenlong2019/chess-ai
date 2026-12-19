import { getCapabilities, signOut } from './cloudApi';

export async function readAccount(): Promise<string | null> {
  try {
    const capabilities = await getCapabilities();
    return capabilities.authenticated ? capabilities.account?.username ?? '已登录' : null;
  } catch {
    return null;
  }
}

export async function signOutAccount(): Promise<boolean> {
  try {
    await signOut();
    return true;
  } catch {
    return false;
  }
}
