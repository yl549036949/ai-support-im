import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auth } from './api';

let values: Map<string, string>;
beforeEach(() => {
  values = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('Blank Desk browser sessions', () => {
  it('starts without a session on a fresh installation', () => {
    expect(auth.token()).toBeNull(); expect(values.size).toBe(0);
  });
  it('migrates an existing session without making the user log in again', () => {
    values.set('ai-support-token', 'existing-session');
    expect(auth.token()).toBe('existing-session');
    expect(values.get('blank-desk-token')).toBe('existing-session');
    expect(values.has('ai-support-token')).toBe(false);
  });
  it('keeps the latest session and removes the old key on a new login', () => {
    values.set('blank-desk-token', 'current-session'); values.set('ai-support-token', 'old-session');
    expect(auth.token()).toBe('current-session'); auth.save('new-session');
    expect(auth.token()).toBe('new-session'); expect(values.has('ai-support-token')).toBe(false);
  });
  it('clears both session keys so logout cannot restore an old session', () => {
    values.set('blank-desk-token', 'current-session'); values.set('ai-support-token', 'old-session');
    auth.clear(); expect(auth.token()).toBeNull(); expect(values.size).toBe(0);
  });
});
