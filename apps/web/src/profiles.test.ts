import { describe, expect, it } from 'vitest';
import { updateMessageProfiles, updateTicketProfile } from './profiles';
import type { AccountProfile, Message, Ticket } from './types';

describe('loaded avatar synchronization', () => {
  const profile: AccountProfile = { id: 'agent', projectId: 'project', displayName: '新昵称', avatarUrl: 'new-avatar', avatarColor: '#175CD3' };
  const messages: Message[] = [
    { id: '1', ticketId: 'ticket', senderId: 'agent', senderType: 'AGENT', senderName: '历史昵称', senderAvatarUrl: 'old-avatar', content: '历史回复', createdAt: '2026-01-01' },
    { id: '2', ticketId: 'ticket', senderId: 'other', senderType: 'AGENT', senderName: '其他客服', senderAvatarUrl: 'other-avatar', content: '其他回复', createdAt: '2026-01-01' },
  ];

  it('replaces avatars in loaded history without altering message contents or other senders', () => {
    const next = updateMessageProfiles(messages, profile);
    expect(next[0]).toEqual({ ...messages[0], senderAvatarUrl: 'new-avatar', senderAvatarColor: '#175CD3' });
    expect(next[1]).toBe(messages[1]);
    expect(messages[0]!.senderAvatarUrl).toBe('old-avatar');
  });

  it('clears loaded images when an avatar is removed', () => {
    expect(updateMessageProfiles(messages, { ...profile, avatarUrl: null })[0]!.senderAvatarUrl).toBeNull();
    const ticket = { id: 'ticket', robotId: 'agent', robotAvatarUrl: 'old-avatar' } as Ticket;
    expect(updateTicketProfile(ticket, { ...profile, avatarUrl: null })).toMatchObject({ robotName: '新昵称', robotAvatarUrl: null, robotAvatarColor: '#175CD3' });
    const unrelated = { ...ticket, robotId: 'other' };
    expect(updateTicketProfile(unrelated, profile)).toBe(unrelated);
  });
});
