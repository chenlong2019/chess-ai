export type AccountInfo = {
  username: string;
  nickname?: string;
  avatar?: string | null;
  isAdmin?: boolean;
};

export type AccountProfile = {
  username: string;
  nickname: string;
  avatar: string | null;
};

export function toAccountProfile(account: AccountInfo): AccountProfile {
  const avatar = typeof account.avatar === 'string' && account.avatar.startsWith('data:image/') ? account.avatar : null;
  return {
    username: account.username,
    nickname: account.nickname?.trim() || account.username,
    avatar,
  };
}
