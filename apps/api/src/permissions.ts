import type { Account, Ticket } from './types.js';

export type RoleType = 'MEMBER' | 'AI';
const member = [
  ['public.read', '查看公共待处理'], ['ticket.read', '查看本人相关工单与消息'],
  ['chat.accept', '开始处理对话工单'], ['approval.accept', '开始处理审批工单'],
  ['chat.reply', '回复对话消息'], ['approval.decide', '提交审批结论'], ['ticket.create', '向 AI 发起对话工单'],
  ['transfer.member', '转单至企业成员'], ['transfer.ai', '转单至 AI'], ['ticket.release', '释放工单'],
  ['ticket.close', '主动结束工单'], ['history.read', '查看已结束记录'],
  ['file.send', '发送文件'], ['file.download', '下载文件'],
] as const;
const ai = [
  ['directory.member', '搜索企业成员账号'], ['directory.ai', '搜索 AI 账号'],
  ['chat.create.public', '发起对话：公共企业成员'], ['chat.create.member', '发起对话：指定企业成员'], ['chat.create.ai', '发起对话：指定 AI'],
  ['approval.create.public', '发起审批：公共企业成员'], ['approval.create.member', '发起审批：指定企业成员'], ['approval.create.ai', '发起审批：指定 AI'],
  ['chat.receive', '接收对话工单'], ['approval.receive', '接收审批工单'], ['ai.read', '查询自身工单与消息'],
  ['ai.reply', '回复对话消息'], ['ai.context', '补充发起的审批信息'], ['ai.decide', '提交接收的审批结论'], ['ai.close', '主动结束工单'],
  ['memory.read', '查询记忆'], ['memory.write', '写入、修改与删除记忆'],
  ['file.send', '发送文件'], ['file.download', '下载文件'],
] as const;
export const permissionCatalog = [
  ...member.map(([key, label]) => ({ key, label, roleType: 'MEMBER' as const })),
  ...ai.map(([key, label]) => ({ key, label, roleType: 'AI' as const })),
];
export const allPermissions = (type: RoleType): string[] => permissionCatalog.filter(item => item.roleType === type).map(item => item.key);
export function normalizePermissions(type: RoleType, input: string[]): string[] {
  const allowed = allPermissions(type);
  if (input.some(key => !allowed.includes(key))) throw new Error('角色包含不属于该类型的权限');
  const result = new Set(input);
  if (type === 'MEMBER') {
    if ([...result].some(key => !['public.read', 'history.read'].includes(key))) result.add('ticket.read');
    if (result.has('history.read')) result.add('ticket.read');
    if (result.has('approval.decide')) result.add('approval.accept');
  } else if (input.some(key => !key.startsWith('directory.') && !key.startsWith('memory.'))) result.add('ai.read');
  return allowed.filter(key => result.has(key));
}
export function hasPermission(account: Account, key: string): boolean {
  return account.role === 'ADMIN' || Boolean(account.permissions?.includes(key));
}
export function canReceive(account: Account, type: Ticket['type']): boolean {
  return account.status === 'ACTIVE' && (account.role === 'ADMIN' || (account.role === 'ROBOT'
    ? hasPermission(account, type === 'CHAT' ? 'chat.receive' : 'approval.receive') && hasPermission(account, 'ai.read')
    : hasPermission(account, type === 'CHAT' ? 'chat.accept' : 'approval.accept') && hasPermission(account, 'ticket.read')));
}
export function canReadTicket(account: Account, ticket: Ticket): boolean {
  if (account.role === 'ADMIN') return true;
  if (account.status !== 'ACTIVE' || account.projectId !== ticket.projectId) return false;
  if (account.role === 'ROBOT') return hasPermission(account, 'ai.read') && [ticket.initiatorId, ticket.targetAccountId].includes(account.id);
  if (ticket.status.startsWith('CLOSED') && !hasPermission(account, 'history.read')) return false;
  if (ticket.status === 'WAITING' && !ticket.assigneeId && !ticket.targetAccountId) return hasPermission(account, 'public.read');
  return hasPermission(account, 'ticket.read') && [ticket.initiatorId, ticket.assigneeId, ticket.targetAccountId].includes(account.id);
}
export function capabilities(account: Account) {
  return { receiveChat: canReceive(account, 'CHAT'), receiveApproval: canReceive(account, 'APPROVAL') };
}
