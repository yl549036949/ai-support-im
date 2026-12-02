import { randomUUID } from 'node:crypto';
import type { Account, Message, Ticket } from './types.js';

export interface ImGateway {
  registerUser(account: Account): Promise<void>;
  createTicketGroup(ticket: Ticket, robot: Account, agent: Account): Promise<string>;
  sendTicketMessage(ticket: Ticket, message: Message, sender: Account): Promise<string | null>;
}

export class MockImGateway implements ImGateway {
  async registerUser(): Promise<void> {}
  async createTicketGroup(ticket: Ticket): Promise<string> { return `ticket_${ticket.id}`; }
  async sendTicketMessage(): Promise<string> { return `mock_msg_${randomUUID()}`; }
}

class ImApiError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

export class OpenImGateway implements ImGateway {
  constructor(private readonly apiAddress: string, private readonly adminToken: string) {}

  private async post<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(`${this.apiAddress.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        operationID: randomUUID(),
        token: this.adminToken,
      },
      body: JSON.stringify(body),
    });
    const result = await response.json() as { errCode: number; errMsg?: string; errDlt?: string; data?: T };
    if (!response.ok || result.errCode !== 0) {
      throw new ImApiError(result.errCode, `OpenIM ${path} failed: ${result.errCode} ${result.errMsg ?? ''} ${result.errDlt ?? ''}`);
    }
    return result.data as T;
  }

  private async userExists(userId: string): Promise<boolean> {
    try {
      const data = await this.post<{ usersInfo?: Array<{ userID: string }> }>('/user/get_users_info', { userIDs: [userId] });
      return Boolean(data.usersInfo?.some(user => user.userID === userId));
    } catch (error) {
      if (error instanceof ImApiError && error.code === 1004) return false;
      throw error;
    }
  }

  async registerUser(account: Account): Promise<void> {
    // Administrators join project conversations without a separate project account.
    if (account.role === 'ADMIN' && await this.userExists(account.openimUserId)) return;
    try {
      await this.post('/user/user_register', { users: [{ userID: account.openimUserId, nickname: account.displayName, faceURL: '' }] });
    } catch (error) {
      // Two simultaneous conversations may initialize the same administrator.
      if (account.role === 'ADMIN' && await this.userExists(account.openimUserId)) return;
      throw error;
    }
  }

  async createTicketGroup(ticket: Ticket, robot: Account, agent: Account): Promise<string> {
    const groupID = ticket.openimGroupId ?? `ticket_${ticket.id}`;
    const data = await this.post<{ groupInfo?: { groupID?: string } }>('/group/create_group', {
      memberUserIDs: [agent.openimUserId], adminUserIDs: [], ownerUserID: robot.openimUserId,
      groupInfo: {
        groupID, groupName: ticket.title, notification: '', introduction: `AI support ticket ${ticket.id}`,
        faceURL: '', ownerUserID: robot.openimUserId, groupType: 2, needVerification: 0,
        lookMemberInfo: 0, applyMemberFriend: 0, ex: JSON.stringify({ ticketId: ticket.id, projectId: ticket.projectId }),
      },
    });
    return data.groupInfo?.groupID ?? groupID;
  }

  async sendTicketMessage(ticket: Ticket, message: Message, sender: Account): Promise<string | null> {
    if (!ticket.openimGroupId) return null;
    const data = await this.post<{ serverMsgID?: string }>('/msg/send_msg', {
      sendID: sender.openimUserId, recvID: '', groupID: ticket.openimGroupId,
      senderNickname: message.senderName, senderFaceURL: '', senderPlatformID: 10,
      content: { content: message.content }, contentType: 101, sessionType: 3,
      isOnlineOnly: false, notOfflinePush: false,
      offlinePushInfo: { title: ticket.title, desc: message.content, ex: JSON.stringify({ ticketId: ticket.id }) },
      ex: JSON.stringify({ ticketId: ticket.id, messageId: message.id }),
    });
    return data.serverMsgID ?? null;
  }
}

export function createImGateway(): ImGateway {
  if (process.env.IM_MODE === 'openim') {
    if (!process.env.OPENIM_API_ADDRESS || !process.env.OPENIM_ADMIN_TOKEN) {
      throw new Error('IM_MODE=openim requires OPENIM_API_ADDRESS and OPENIM_ADMIN_TOKEN');
    }
    return new OpenImGateway(process.env.OPENIM_API_ADDRESS, process.env.OPENIM_ADMIN_TOKEN);
  }
  return new MockImGateway();
}
