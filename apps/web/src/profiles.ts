import type { AccountProfile, Message, Ticket } from './types';

export function updateTicketProfile(ticket: Ticket, profile: AccountProfile): Ticket {
  return ticket.robotId === profile.id ? {
    ...ticket, robotName: profile.displayName, robotAvatarUrl: profile.avatarUrl, robotAvatarColor: profile.avatarColor,
  } : ticket;
}

export function updateMessageProfiles(messages: Message[], profile: AccountProfile): Message[] {
  return messages.map(message => message.senderId === profile.id ? {
    ...message, senderAvatarUrl: profile.avatarUrl, senderAvatarColor: profile.avatarColor,
  } : message);
}
