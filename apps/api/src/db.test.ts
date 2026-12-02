import { describe, expect, it } from 'vitest';
import { Store } from './db.js';
import { seedTestData } from './test-support/fixtures.js';

function fixture() {
  const store = new Store(':memory:');
  seedTestData(store);
  const project = store.listProjects()[0]!;
  const accounts = store.listAccounts(project.id);
  const robot = accounts.find(account => account.role === 'ROBOT')!;
  const agents = accounts.filter(account => account.role === 'AGENT');
  return { store, project, robot, agents };
}

describe('ticket lifecycle', () => {
  it('allows exactly one agent to accept a waiting ticket', () => {
    const { store, project, robot, agents } = fixture();
    const { ticket } = store.createTicket({
      projectId: project.id, robotId: robot.id, title: 'Need approval', content: 'Can I deploy?',
    });

    const first = store.acceptTicket(ticket.id, agents[0]!.id, `ticket_${ticket.id}`);
    const second = store.acceptTicket(ticket.id, agents[1]!.id, `ticket_${ticket.id}`);

    expect(first?.status).toBe('PROCESSING');
    expect(first?.assigneeId).toBe(agents[0]!.id);
    expect(second).toBeNull();
  });

  it('refreshes the inactivity deadline after every message', () => {
    const { store, project, robot, agents } = fixture();
    const { ticket } = store.createTicket({
      projectId: project.id, robotId: robot.id, title: 'Blocked', content: 'Need a human',
    });
    const accepted = store.acceptTicket(ticket.id, agents[0]!.id, `ticket_${ticket.id}`)!;
    const oldExpiry = accepted.expiresAt;
    const message = store.addMessage({
      ticketId: ticket.id, senderId: agents[0]!.id, senderType: 'AGENT', senderName: agents[0]!.displayName, content: 'I am checking it.',
    });

    expect(message).not.toBeNull();
    expect(store.getTicket(ticket.id)?.expiresAt).not.toBeNull();
    expect(new Date(store.getTicket(ticket.id)!.expiresAt!).getTime()).toBeGreaterThanOrEqual(new Date(oldExpiry!).getTime());
  });

  it('closes only expired processing tickets', () => {
    const { store, project, robot, agents } = fixture();
    const { ticket } = store.createTicket({
      projectId: project.id, robotId: robot.id, title: 'Timeout test', content: 'Hello?',
    });
    store.acceptTicket(ticket.id, agents[0]!.id, `ticket_${ticket.id}`);
    store.db.prepare(`UPDATE tickets SET expires_at = ? WHERE id = ?`).run(new Date(Date.now() - 1000).toISOString(), ticket.id);

    const closed = store.closeExpiredTickets();

    expect(closed).toHaveLength(1);
    expect(closed[0]?.status).toBe('CLOSED_TIMEOUT');
    expect(store.addMessage({
      ticketId: ticket.id, senderId: robot.id, senderType: 'ROBOT', senderName: robot.displayName, content: 'too late',
    })).toBeNull();
  });
});
