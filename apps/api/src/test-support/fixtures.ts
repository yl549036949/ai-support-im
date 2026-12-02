import { Store } from '../db.js';
import { encryptAccountApiKey, hashToken } from '../security.js';

// Explicit test data only. Application startup never imports this module.
export function seedTestData(store: Store): void {
  store.initializeAdministrator({ username: 'admin', password: 'admin123' });
  const project = store.createProject({ name: '演示项目', idleTimeoutMinutes: 20 });
  const robot = store.createAccount({ projectId: project.id, role: 'ROBOT', username: 'demo-bot', displayName: '演示 AI' }).account;
  store.db.prepare('UPDATE accounts SET api_key_hash = ?, api_key_encrypted = ? WHERE id = ?')
    .run(hashToken('demo-ai-key'), encryptAccountApiKey('demo-ai-key'), robot.id);
  for (const [username, displayName] of [['member1', '成员小林'], ['member2', '成员小周']] as const) {
    store.createAccount({ projectId: project.id, role: 'AGENT', username, displayName, password: '123456' });
  }
}
