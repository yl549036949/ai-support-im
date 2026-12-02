import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { Store } from './db.js';
import { seedTestData } from './test-support/fixtures.js';
import { MockImGateway } from './openim.js';
import { createApplication } from './server.js';

function fixture() {
  const store = new Store(':memory:');
  seedTestData(store);
  const project = store.listProjects()[0]!;
  const accounts = store.listAccounts(project.id);
  const robot = accounts.find(account => account.role === 'ROBOT')!;
  const agent = accounts.find(account => account.role === 'AGENT')!;
  const application = createApplication({ store, im: new MockImGateway() });
  return { application, store, project, robot, agent };
}

describe('AI ticket API', () => {
  it('lets the owning AI close a waiting ticket and safely retry', async () => {
    const { application, store, project, robot } = fixture();
    const { ticket } = store.createTicket({
      projectId: project.id, robotId: robot.id, title: 'Need confirmation', content: 'Can I continue?',
    });

    const closed = await request(application.app)
      .post(`/api/ai/tickets/${ticket.id}/close`)
      .set('x-api-key', 'demo-ai-key')
      .send({ message: '已通过其他方式确认，问题已解决，可以继续执行。' })
      .expect(200);

    expect(closed.body.alreadyClosed).toBe(false);
    expect(closed.body.ticket).toMatchObject({ status: 'CLOSED_MANUAL', assigneeId: null });
    expect(closed.body.ticket.closeReason).toBe('AI 主动结束：已通过其他方式确认，问题已解决，可以继续执行。');
    expect(closed.body.message).toMatchObject({
      senderType: 'ROBOT', senderName: robot.displayName, content: '已通过其他方式确认，问题已解决，可以继续执行。',
    });
    expect(store.listMessages(ticket.id)).toHaveLength(2);
    expect(store.listTickets({ projectId: project.id })[0]?.lastMessage).toBe('已通过其他方式确认，问题已解决，可以继续执行。');

    const retried = await request(application.app)
      .post(`/api/ai/tickets/${ticket.id}/close`)
      .set('x-api-key', 'demo-ai-key')
      .send({ message: '已通过其他方式确认，问题已解决，可以继续执行。' })
      .expect(200);
    expect(retried.body.alreadyClosed).toBe(true);
    expect(retried.body.ticket.id).toBe(ticket.id);
    expect(store.listMessages(ticket.id)).toHaveLength(2);
  });

  it('requires a resolution message before the owning AI can close a processing ticket', async () => {
    const { application, store, project, robot, agent } = fixture();
    const { ticket } = store.createTicket({
      projectId: project.id, robotId: robot.id, title: 'Need help', content: 'Please investigate',
    });
    store.acceptTicket(ticket.id, agent.id, `ticket_${ticket.id}`);

    await request(application.app)
      .post(`/api/ai/tickets/${ticket.id}/close`)
      .set('x-api-key', 'demo-ai-key')
      .send({})
      .expect(400);
    expect(store.getTicket(ticket.id)?.status).toBe('PROCESSING');
    expect(store.listMessages(ticket.id)).toHaveLength(1);

    const closed = await request(application.app)
      .post(`/api/ai/tickets/${ticket.id}/close`)
      .set('x-api-key', 'demo-ai-key')
      .send({ message: '已按客服建议完成配置并验证通过，问题已经解决。' })
      .expect(200);

    expect(closed.body.ticket).toMatchObject({ status: 'CLOSED_MANUAL', assigneeId: agent.id });
    expect(closed.body.ticket.closeReason).toBe('AI 主动结束：已按客服建议完成配置并验证通过，问题已经解决。');
    expect(store.listMessages(ticket.id).at(-1)).toMatchObject({
      senderType: 'ROBOT', content: '已按客服建议完成配置并验证通过，问题已经解决。',
    });
  });

  it('rejects an AI trying to close another robot\'s ticket', async () => {
    const { application, store, project, robot } = fixture();
    const { ticket } = store.createTicket({
      projectId: project.id, robotId: robot.id, title: 'Private ticket', content: 'Do not expose',
    });
    const other = store.createAccount({
      projectId: project.id, username: 'other-ai', displayName: 'Other AI', role: 'ROBOT',
    });

    await request(application.app)
      .post(`/api/ai/tickets/${ticket.id}/close`)
      .set('x-api-key', other.apiKey!)
      .send({ message: 'try to close' })
      .expect(403);
    expect(store.getTicket(ticket.id)?.status).toBe('WAITING');
  });
});
