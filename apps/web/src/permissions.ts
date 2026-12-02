import type { Account } from './types';
export function hasPermission(account: Account, key: string): boolean {
  return account.role === 'ADMIN' || Boolean(account.permissions?.includes(key));
}
