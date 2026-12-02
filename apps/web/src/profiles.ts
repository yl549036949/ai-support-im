import type { AccountProfile, Message, Ticket } from './types';

/** Live events carry ticket state, while list/detail responses also carry display fields. */
export function mergeTicketDetails(value: Ticket, previous?: Ticket | null): Ticket {
  if (!previous || previous.id !== value.id) return value;
  const sameTarget = value.targetAccountId === previous.targetAccountId;
  return {
    ...previous, ...value,
    projectName: value.projectName ?? previous.projectName,
    robotName: value.robotName ?? previous.robotName,
    robotAvatarUrl: value.robotAvatarUrl === undefined ? previous.robotAvatarUrl : value.robotAvatarUrl,
    robotAvatarColor: value.robotAvatarColor ?? previous.robotAvatarColor,
    initiatorName: value.initiatorName ?? previous.initiatorName,
    initiatorRole: value.initiatorRole ?? previous.initiatorRole,
    targetName: value.targetAccountId === null ? null : value.targetName ?? (sameTarget ? previous.targetName : undefined),
    targetRole: value.targetAccountId === null ? null : value.targetRole ?? (sameTarget ? previous.targetRole : undefined),
    assigneeName: value.assigneeId === null ? null : value.assigneeName ?? (value.assigneeId === previous.assigneeId ? previous.assigneeName : undefined),
    lastMessage: value.lastMessage ?? previous.lastMessage,
  };
}

export function updateTicketProfile(ticket: Ticket, profile: AccountProfile): Ticket {
  if (![ticket.robotId, ticket.initiatorId, ticket.targetAccountId, ticket.assigneeId].includes(profile.id)) return ticket;
  return {
    ...ticket,
    ...(ticket.robotId === profile.id ? { robotName: profile.displayName, robotAvatarUrl: profile.avatarUrl, robotAvatarColor: profile.avatarColor } : {}),
    ...(ticket.initiatorId === profile.id ? { initiatorName: profile.displayName } : {}),
    ...(ticket.targetAccountId === profile.id ? { targetName: profile.displayName } : {}),
    ...(ticket.assigneeId === profile.id ? { assigneeName: profile.displayName } : {}),
  };
}

export function updateMessageProfiles(messages: Message[], profile: AccountProfile): Message[] {
  return messages.map(message => message.senderId === profile.id ? {
    ...message, senderAvatarUrl: profile.avatarUrl, senderAvatarColor: profile.avatarColor,
  } : message);
}
