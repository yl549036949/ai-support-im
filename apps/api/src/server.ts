import { createServer } from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { Server as SocketServer } from 'socket.io';
import { z, ZodError } from 'zod';
import QRCode from 'qrcode';
import { Store, BusinessError } from './db.js';
import { APPROVAL_OTHER_OPTION } from './approval.js';
import { hasPermission, canReadTicket, canReceive, permissionCatalog } from './permissions.js';
import { RoleError } from './roles.js';
import { FileError } from './files.js';
import { FileStorage } from './file-storage.js';
import { registerFileRoutes } from './file-routes.js';
import { metadataSchema } from './metadata.js';
import { registerMemoryRoutes, secretMatches, memoryErrorHandler } from './memory/routes.js';
import { MemoryError, type AiMemoryIdentity, type MemoryStore } from './memory/store.js';
import type { MemoryEngine } from './memory/engine.js';
import type { Account, Project, Ticket } from './types.js';
import {
  assertWebhookConfiguration, createSigningSecret, encryptSigningSecret, decryptSigningSecret, validateWebhookUrl, WEBHOOK_EVENT_TYPES, WebhookDispatcher,
} from './webhooks.js';

interface RequestWithAccount extends Request {
  account?: Account;
  project?: Project;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code = 'REQUEST_FAILED') {
    super(message);
  }
}

const loginSchema = z.object({
  username: z.string().min(1), password: z.string().min(1),
});
const projectSchema = z.object({
  name: z.string().min(2).max(60),
  idleTimeoutMinutes: z.number().int().min(1).max(1440).default(20),
  waitingTimeoutMinutes: z.number().int().min(0).max(43200).default(0),
  maxOpenTicketsPerAi: z.number().int().min(0).max(10000).default(0),
});
const projectUpdateSchema = z.object({
  name: projectSchema.shape.name.optional(), idleTimeoutMinutes: projectSchema.shape.idleTimeoutMinutes.removeDefault().optional(),
  waitingTimeoutMinutes: projectSchema.shape.waitingTimeoutMinutes.removeDefault().optional(),
  maxOpenTicketsPerAi: projectSchema.shape.maxOpenTicketsPerAi.removeDefault().optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
}).strict()
  .refine(value => Object.values(value).some(item => item !== undefined), { message: '至少修改一个字段' });
const avatarSchema = z.string().max(280000).refine(value => {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/.exec(value);
  if (!match) return false;
  const bytes = Buffer.from(match[2]!, 'base64');
  return bytes.length <= 200 * 1024 && (match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    : match[1] === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216
    : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP');
}, '请上传 200KB 以内的 PNG、JPEG 或 WebP 图片').nullable().optional();
const descriptionSchema = z.string().trim().max(1000).optional();
const accountDirectoryPageSchema = z.object({
  keyword: z.string().trim().max(200).default(''),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});
const accountSchema = z.object({
  roleId: z.string().uuid().optional(), roleType: z.enum(['MEMBER', 'AI']).optional(),
  description: descriptionSchema,
  username: z.string().min(3).max(40).regex(/^[a-zA-Z0-9._-]+$/),
  displayName: z.string().min(1).max(40),
  role: z.enum(['ROBOT', 'AGENT']),
  password: z.string().min(6).max(100).optional(),
  avatarUrl: avatarSchema,
}).superRefine((value, context) => {
  if (value.role === 'AGENT' && !value.password) context.addIssue({ code: 'custom', message: '企业成员账号必须设置至少 6 位密码', path: ['password'] });
});
const accountUpdateSchema = z.object({
  roleId: z.string().uuid().optional(),
  description: descriptionSchema,
  avatarUrl: avatarSchema,
  displayName: z.string().trim().min(1).max(40).optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  password: z.string().min(6).max(100).optional(),
}).strict().refine(value => Object.values(value).some(item => item !== undefined), { message: '至少修改一个字段' });
const projectAccountSchema = accountSchema.strict().superRefine((value, context) => {
  if (value.role === 'ROBOT' && value.password !== undefined) {
    context.addIssue({ code: 'custom', message: 'AI 账号不使用登录密码', path: ['password'] });
  }
});
const attachmentIdsSchema = z.array(z.string().uuid()).max(10).default([]).refine(ids => new Set(ids).size === ids.length, '附件不能重复');
const ticketSchema = z.object({ title: z.string().trim().min(1).max(120), content: z.string().trim().min(1).max(10_000),
  metadata: metadataSchema,
  attachmentIds: attachmentIdsSchema,
  targetAccountId: z.string().uuid().optional(),
  type: z.enum(['CHAT', 'APPROVAL']).default('CHAT'), options: z.array(z.string().trim().min(1).max(200)).min(2).max(11).optional(),
}).superRefine((value, ctx) => {
  const businessOptions = value.options?.filter(option => option !== APPROVAL_OTHER_OPTION);
  if (value.type === 'APPROVAL' && (!businessOptions || businessOptions.length < 2 || businessOptions.length > 10 || new Set(businessOptions).size !== businessOptions.length)) ctx.addIssue({ code: 'custom', message: '审批工单需要 2–10 个不重复的业务选项，“其他”由系统统一提供', path: ['options'] });
  if (value.type === 'CHAT' && value.options) ctx.addIssue({ code: 'custom', message: '对话工单不支持审批选项', path: ['options'] });
});
const messageSchema = z.object({ content: z.string().trim().max(10_000).default(''), metadata: metadataSchema, attachmentIds: attachmentIdsSchema })
  .refine(value => Boolean(value.content || value.attachmentIds.length), '请输入消息或添加附件');
const closeTicketSchema = z.preprocess(value => value ?? {}, z.object({
  metadata: metadataSchema,
  message: z.preprocess(
    value => typeof value === 'string' ? value : '',
    z.string().trim().min(1, '结束工单前必须填写解决说明').max(500),
  ),
}).strict());
const webhookEventSchema = z.enum([
  'ticket.created', 'ticket.processing', 'ticket.message.agent', 'ticket.message.robot',
  'ticket.closed.manual', 'ticket.closed.timeout',
  'ticket.transferred', 'ticket.released', 'ticket.approval.completed',
]);
const webhookSchema = z.object({
  name: z.string().trim().min(1).max(60),
  url: z.string().trim().min(1).max(2048),
  eventTypes: z.array(webhookEventSchema).min(1),
  robotId: z.string().uuid().nullable().optional(),
  timeoutSeconds: z.number().int().min(1).max(30).default(5),
  maxRetries: z.number().int().min(0).max(10).default(5),
});
const webhookUpdateSchema = webhookSchema.partial().extend({ status: z.enum(['ACTIVE', 'DISABLED']).optional() });
const projectAccessKeySchema = z.object({ name: z.string().trim().min(1).max(60) });
const projectAccessKeyUpdateSchema = z.object({ status: z.enum(['ACTIVE', 'DISABLED']) });
const projectRobotSchema = z.object({
  roleId: z.string().uuid().optional(),
  description: descriptionSchema,
  username: z.string().min(3).max(40).regex(/^[a-zA-Z0-9._-]+$/),
  displayName: z.string().min(1).max(40),
});
const projectRobotUpdateSchema = z.object({
  roleId: z.string().uuid().optional(),
  description: descriptionSchema,
  displayName: z.string().trim().min(1).max(40).optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
}).strict().refine(value => Object.values(value).some(item => item !== undefined), { message: '至少修改一个字段' });

function bearer(req: Request): string | null {
  const value = req.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7) : null;
}

function routeParam(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string') throw new HttpError(400, '路径参数无效', 'INVALID_PATH_PARAMETER');
  return value;
}

function normalizeAccountInput(body: unknown) {
  if (!body || typeof body !== 'object') return body;
  const value = body as Record<string, unknown>;
  const role = value.roleType === 'MEMBER' ? 'AGENT' : value.roleType === 'AI' ? 'ROBOT' : undefined;
  if (role && value.role && role !== value.role) throw new HttpError(400, '角色类型字段不一致', 'ROLE_TYPE_MISMATCH');
  return role ? { ...value, role } : value;
}
const roleSchema = z.object({ name: z.string().trim().min(1).max(60), roleType: z.enum(['MEMBER', 'AI']),
  description: z.string().trim().max(1000).default(''), permissions: z.array(z.string()).max(100), isDefault: z.boolean().optional() }).strict();

export function createApplication(options?: { store?: Store; webhookDispatcher?: WebhookDispatcher; uploadDirectory?: string; memoryStore?: MemoryStore; memoryEngine?: MemoryEngine; memoryDirectory?: string }) {
  assertWebhookConfiguration();
  const store = options?.store ?? new Store(process.env.DATABASE_PATH ?? './data/dev.sqlite');
  store.initializeAdministrator({ username: process.env.INITIAL_ADMIN_USERNAME, password: process.env.INITIAL_ADMIN_PASSWORD });
  const app = express();
  const httpServer = createServer(app);
  const allowedOrigin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const io = new SocketServer(httpServer, { cors: { origin: allowedOrigin } });
  const webhookDispatcher = options?.webhookDispatcher ?? new WebhookDispatcher(store);
  const fileStorage = new FileStorage(store.files, options?.uploadDirectory ?? process.env.FILE_STORAGE_PATH ?? './data/uploads');
  const onlineAgentConnections = new Map<string, number>();
  function notifyAccountProfile(account: Account) {
    const { id, projectId, displayName, description, avatarUrl, avatarColor } = account;
    const rooms = ['admins', `account:${id}`];
    if (projectId) rooms.push(`project:${projectId}`);
    io.to(rooms).emit('account.profile.updated', { id, projectId, displayName, description, avatarUrl, avatarColor });
    refreshAccountAccess([id]);
  }
  function requirePermission(account: Account, permission: string) {
    if (!hasPermission(account, permission)) throw new HttpError(403, '当前角色没有此操作权限', 'PERMISSION_DENIED');
  }
  function refreshAccountAccess(ids: string[]) {
    for (const socket of io.sockets.sockets.values()) {
      if (!ids.includes((socket.data.account as Account).id)) continue;
      const current = store.getAccount((socket.data.account as Account).id);
      if (!current || current.status !== 'ACTIVE') { socket.disconnect(true); continue; }
      socket.data.account = current;
      for (const room of socket.rooms) if (room.startsWith('ticket:') || room.startsWith('project:')) void socket.leave(room);
      if (current.projectId && hasPermission(current, 'public.read')) void socket.join(`project:${current.projectId}`);
      socket.emit('account.permissions.updated', { account: current });
    }
    io.to('admins').emit('roles.updated');
  }
  const attempts = new Map<string, { count: number; until: number }>();
  function throttle(key: string) {
    const timestamp = Date.now();
    for (const [entry, value] of attempts) if (value.until < timestamp) attempts.delete(entry);
    const value = attempts.get(key) ?? { count: 0, until: timestamp + 300000 };
    if (value.count >= 10) throw new HttpError(429, '尝试次数过多，请 5 分钟后重试', 'RATE_LIMITED');
    value.count++; attempts.set(key, value);
  }

  app.use(cors({ origin: allowedOrigin }));
  app.use(express.json({ limit: '1mb' }));

  function requireUser(roles?: Account['role'][]) {
    return (req: RequestWithAccount, _res: Response, next: NextFunction) => {
      const token = bearer(req);
      const account = token ? store.accountBySession(token) : null;
      if (!account) return next(new HttpError(401, '请先登录', 'UNAUTHORIZED'));
      if (roles && !roles.includes(account.role)) return next(new HttpError(403, '无权执行此操作', 'FORBIDDEN'));
      req.account = account;
      next();
    };
  }

  function requireRobot(req: RequestWithAccount, _res: Response, next: NextFunction) {
    const value = req.header('x-api-key');
    const robot = value ? store.robotByApiKey(value) : null;
    if (!robot) return next(new HttpError(401, 'AI API Key 无效', 'INVALID_API_KEY'));
    req.account = robot;
    next();
  }

  function requireProjectAccess(req: RequestWithAccount, _res: Response, next: NextFunction) {
    const value = req.header('x-project-key');
    const project = value ? store.projectByAccessKey(value) : null;
    if (!project) return next(new HttpError(401, '项目接入密钥无效', 'INVALID_PROJECT_KEY'));
    if (project.id !== routeParam(req, 'projectId')) return next(new HttpError(403, '项目接入密钥不属于该项目', 'PROJECT_KEY_FORBIDDEN'));
    req.project = project;
    next();
  }

  function roleList(query: unknown) {
    const input = z.object({ roleType: z.enum(['MEMBER', 'AI']).optional(), keyword: z.string().trim().max(200).default('') }).parse(query);
    const keyword = input.keyword.toLowerCase();
    return store.roles.list(input.roleType).filter(role => !keyword || [role.name, role.description].some(value => value.toLowerCase().includes(keyword)));
  }
  app.get('/api/roles', requireUser(['ADMIN']), (req, res, next) => {
    try { res.json({ roles: roleList(req.query), permissionCatalog }); } catch (error) { next(error); }
  });
  app.post('/api/roles', requireUser(['ADMIN']), (req, res, next) => {
    try { const role = store.roles.create(roleSchema.parse(req.body)); refreshAccountAccess([]); res.status(201).json({ role }); } catch (error) { next(error); }
  });
  app.patch('/api/roles/:roleId', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const input = roleSchema.omit({ roleType: true }).partial().strict().refine(value => Object.values(value).some(item => item !== undefined), '至少修改一个字段').parse(req.body);
      const role = store.roles.update(routeParam(req, 'roleId'), input);
      refreshAccountAccess((store.db.prepare("SELECT id FROM accounts WHERE role_id = ? AND status <> 'DELETED'").all(role.id) as Array<{ id: string }>).map(row => row.id));
      res.json({ role });
    } catch (error) { next(error); }
  });
  app.delete('/api/roles/:roleId', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const input = z.object({ replacementRoleId: z.string().uuid().optional() }).strict().parse(req.body ?? {});
      const affected = store.roles.delete(routeParam(req, 'roleId'), input.replacementRoleId); refreshAccountAccess(affected); res.status(204).end();
    } catch (error) { next(error); }
  });
  app.get('/api/open/projects/:projectId/roles', requireProjectAccess, (req, res, next) => {
    try { res.json({ roles: roleList(req.query).map(({ accountCount: _count, ...role }) => role), permissionCatalog }); } catch (error) { next(error); }
  });

  function assertTicketAccess(ticket: Ticket | null, account: Account): Ticket {
    if (!ticket) throw new HttpError(404, '工单不存在', 'TICKET_NOT_FOUND');
    if (canReadTicket(account, ticket)) return ticket;
    throw new HttpError(403, '无权访问该工单', 'FORBIDDEN');
  }

  function emitTicketEvent(event: string, ticket: Ticket, payload: unknown = ticket, extraAccountId?: string) {
    for (const socket of io.sockets.sockets.values()) {
      const account = store.getAccount((socket.data.account as Account).id);
      if (!account || account.status !== 'ACTIVE') continue;
      if (canReadTicket(account, ticket)) socket.emit(event, payload);
      else if (event !== 'message.created' && (account.id === extraAccountId
        || (account.projectId === ticket.projectId && hasPermission(account, 'ticket.read') && [ticket.initiatorId, ticket.assigneeId, ticket.targetAccountId].includes(account.id))
        || (account.projectId === ticket.projectId && !ticket.targetAccountId && hasPermission(account, 'public.read')))) {
        socket.emit(event, { id: ticket.id, status: ticket.status, assigneeId: ticket.assigneeId, targetAccountId: ticket.targetAccountId, initiatorId: ticket.initiatorId, transferred: ticket.transferred });
      }
    }
  }

  function requestKey(req: Request) { return z.string().trim().min(1).max(128).optional().parse(req.header('Idempotency-Key')); }
  function requireFileSend(account: Account, ids: string[]) { if (ids.length) requirePermission(account, 'file.send'); }
  function addTicketMessage(ticket: Ticket, sender: Account, input: z.infer<typeof messageSchema>, idempotencyKey?: string) {
    const senderType = sender.role === 'ROBOT' ? 'ROBOT' : 'AGENT';
    const message = store.addMessage({
      ticketId: ticket.id, senderId: sender.id, senderType,
      senderName: sender.displayName, ...input, idempotencyKey,
    });
    if (!message) throw new HttpError(409, '工单已结束，请创建新工单', 'TICKET_CLOSED');
    const updatedTicket = store.getTicket(ticket.id)!;
    emitTicketEvent('message.created', updatedTicket, { message, ticket: updatedTicket });
    return { message, ticket: updatedTicket };
  }

  app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
  const resolveMemoryAi = (key: string): AiMemoryIdentity | null => {
    const ai = store.robotByApiKey(key);
    if (!ai?.projectId || store.getProject(ai.projectId)?.status !== 'ACTIVE') return null;
    return { accountId: ai.id, projectId: ai.projectId, displayName: ai.displayName, permissions: ai.permissions ?? [] };
  };
  const memoryService = registerMemoryRoutes(app, { requireAdmin: requireUser(['ADMIN']), resolveAi: resolveMemoryAi,
    directory: options?.memoryDirectory ?? process.env.MEMORY_DATA_PATH ?? './data/memory', store: options?.memoryStore, engine: options?.memoryEngine });
  httpServer.on('close', () => memoryService.close());
  app.post('/api/internal/memory/identity', (req, res, next) => {
    try {
      if (!secretMatches(bearer(req) ?? undefined, process.env.MEMORY_AI_AUTH_TOKEN)) throw new HttpError(401, '鉴权连接未授权', 'UNAUTHORIZED');
      const { apiKey } = z.object({ apiKey: z.string().min(1).max(256) }).strict().parse(req.body);
      const identity = resolveMemoryAi(apiKey);
      if (!identity) throw new HttpError(401, 'AI API Key 无效', 'INVALID_API_KEY');
      res.json({ identity });
    } catch (error) { next(error); }
  });
  registerFileRoutes({ app, store, storage: fileStorage, requireUser, requireRobot, requirePermission, assertTicketAccess });

  app.post('/api/auth/login', (req, res, next) => {
    try {
      throttle(`login:${req.ip}:${String(req.body?.username)}`);
      const input = loginSchema.parse(req.body);
      const result = store.login(input.username, input.password);
      if (!result) throw new HttpError(401, '账号或密码错误', 'INVALID_CREDENTIALS');
      res.json(result);
    } catch (error) { next(error); }
  });

  app.get('/api/auth/me', requireUser(), (req: RequestWithAccount, res) => res.json({ account: req.account }));

  app.post('/api/auth/totp', (req, res, next) => {
    try {
      throttle(`totp:${req.ip}`);
      const input = z.object({ challengeToken: z.string().min(1), code: z.string().regex(/^\d{6}$/) }).parse(req.body);
      const result = store.completeTotpLogin(input.challengeToken, input.code);
      if (!result) throw new HttpError(401, '验证码错误、已使用或验证会话已过期', 'INVALID_TOTP');
      res.json(result);
    } catch (error) { next(error); }
  });

  function checkSensitive(account: Account, password: string, code?: string) {
    throttle(`security:${account.id}`);
    if (!store.verifyPasswordForAccount(account.id, password)) throw new HttpError(403, '当前密码错误', 'INVALID_PASSWORD');
    if (account.totpEnabled && !store.verifyAccountTotp(account.id, code ?? '')) throw new HttpError(403, '请填写有效且未使用的谷歌验证码', 'INVALID_TOTP');
  }

  app.patch('/api/account/settings', requireUser(['ADMIN', 'AGENT']), (req: RequestWithAccount, res, next) => {
    try {
      const input = z.object({ description: descriptionSchema, displayName: z.string().trim().min(1).max(40).optional(), username: z.string().min(3).max(40).regex(/^[a-zA-Z0-9._-]+$/).optional(),
        avatarUrl: avatarSchema, password: z.string().min(6).max(100).optional(), currentPassword: z.string().optional(), code: z.string().optional() }).strict().parse(req.body);
      if (input.username !== undefined && input.username !== req.account!.username) throw new HttpError(403, '登录账号创建后不可修改', 'USERNAME_IMMUTABLE');
      if (input.password) checkSensitive(req.account!, input.currentPassword ?? '', input.code);
      const account = store.updateProfile(req.account!.id, input);
      notifyAccountProfile(account);
      const result = input.password ? store.createSession(account.id) : { account };
      if (input.password) io.in(`account:${account.id}`).disconnectSockets(true);
      res.json(result);
    } catch (error) { next(error); }
  });

  app.post('/api/account/totp/setup', requireUser(['ADMIN', 'AGENT']), async (req: RequestWithAccount, res, next) => {
    try {
      if (req.account!.totpEnabled) throw new HttpError(409, '此账号已绑定谷歌验证码');
      throttle(`security:${req.account!.id}`);
      const secret = store.prepareTotp(req.account!.id);
      const uri = `otpauth://totp/${encodeURIComponent(`Blank Desk:${req.account!.username}`)}?secret=${secret}&issuer=Blank%20Desk&algorithm=SHA1&digits=6&period=30`;
      res.json({ secret, qrCode: await QRCode.toDataURL(uri), expiresIn: 600 });
    } catch (error) { next(error); }
  });

  app.post('/api/account/totp/bind', requireUser(['ADMIN', 'AGENT']), (req: RequestWithAccount, res, next) => {
    try {
      throttle(`security:${req.account!.id}`);
      const input = z.object({ code: z.string().regex(/^\d{6}$/, '请输入 6 位数字验证码') }).parse(req.body);
      if (!store.bindTotp(req.account!.id, input.code)) throw new HttpError(400, '验证码错误或绑定密钥已过期', 'INVALID_TOTP');
      io.in(`account:${req.account!.id}`).disconnectSockets(true);
      res.json(store.createSession(req.account!.id));
    } catch (error) { next(error); }
  });

  app.get('/api/projects', requireUser(['ADMIN']), (_req, res) => res.json({ projects: store.listProjects() }));

  app.post('/api/projects', requireUser(['ADMIN']), (req, res, next) => {
    try { res.status(201).json({ project: store.createProject(projectSchema.parse(req.body)) }); }
    catch (error) { next(error); }
  });

  app.patch('/api/projects/:projectId', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const project = store.updateProject(routeParam(req, 'projectId'), projectUpdateSchema.parse(req.body));
      if (!project) throw new HttpError(404, '项目不存在', 'PROJECT_NOT_FOUND');
      res.json({ project });
    } catch (error) { next(error); }
  });

  app.delete('/api/projects/:projectId', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const result = store.deleteProject(routeParam(req, 'projectId'));
      if (result === 'NOT_FOUND') throw new HttpError(404, '项目不存在', 'PROJECT_NOT_FOUND');
      if (result === 'HAS_ACCOUNTS') {
        throw new HttpError(409, '请先删除项目下的全部 AI 机器人和企业成员账号', 'PROJECT_HAS_ACCOUNTS');
      }
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.get('/api/projects/:projectId/access-keys', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      if (!store.getProject(projectId)) throw new HttpError(404, '项目不存在');
      res.json({ accessKeys: store.listProjectAccessKeys(projectId) });
    } catch (error) { next(error); }
  });

  app.post('/api/projects/:projectId/access-keys', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      if (!store.getProject(projectId)) throw new HttpError(404, '项目不存在');
      const input = projectAccessKeySchema.parse(req.body);
      res.status(201).json(store.createProjectAccessKey(projectId, input.name));
    } catch (error) { next(error); }
  });

  app.patch('/api/projects/:projectId/access-keys/:accessKeyId', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      const input = projectAccessKeyUpdateSchema.parse(req.body);
      const accessKey = store.updateProjectAccessKey(routeParam(req, 'accessKeyId'), projectId, input.status);
      if (!accessKey) throw new HttpError(404, '项目接入密钥不存在', 'PROJECT_ACCESS_KEY_NOT_FOUND');
      res.json({ accessKey });
    } catch (error) { next(error); }
  });

  app.delete('/api/projects/:projectId/access-keys/:accessKeyId', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const deleted = store.deleteProjectAccessKey(routeParam(req, 'accessKeyId'), routeParam(req, 'projectId'));
      if (!deleted) throw new HttpError(404, '项目接入密钥不存在', 'PROJECT_ACCESS_KEY_NOT_FOUND');
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.get('/api/projects/:projectId/accounts', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      if (!store.getProject(projectId)) throw new HttpError(404, '项目不存在');
      res.json({ accounts: store.listAccounts(projectId) });
    } catch (error) { next(error); }
  });

  app.post('/api/projects/:projectId/accounts', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const project = store.getProject(routeParam(req, 'projectId'));
      if (!project) throw new HttpError(404, '项目不存在');
      const input = accountSchema.parse(normalizeAccountInput(req.body));
      const result = store.createAccount({ projectId: project.id, ...input });
      res.status(201).json(result);
    } catch (error) { next(error); }
  });

  app.patch('/api/projects/:projectId/accounts/:accountId', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      const accountId = routeParam(req, 'accountId');
      const current = store.getAccount(accountId);
      if (!current || current.projectId !== projectId || current.role === 'ADMIN') throw new HttpError(404, '账号不存在', 'ACCOUNT_NOT_FOUND');
      const input = accountUpdateSchema.parse(req.body);
      if (input.password && current.role !== 'AGENT') throw new HttpError(400, 'AI 账号不使用登录密码', 'ROBOT_PASSWORD_NOT_ALLOWED');
      const account = store.updateAccount(accountId, projectId, input)!;
      notifyAccountProfile(account);
      res.json({ account });
    } catch (error) { next(error); }
  });

  app.delete('/api/projects/:projectId/accounts/:accountId', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      const accountId = routeParam(req, 'accountId');
      const current = store.getAccount(accountId);
      if (!current || current.projectId !== projectId || current.role === 'ADMIN') {
        throw new HttpError(404, '账号不存在', 'ACCOUNT_NOT_FOUND');
      }
      if (!store.deleteAccount(accountId, projectId)) throw new HttpError(404, '账号不存在', 'ACCOUNT_NOT_FOUND');
      io.in(`account:${accountId}`).disconnectSockets(true);
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.get('/api/projects/:projectId/accounts/:accountId/api-key', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      const accountId = routeParam(req, 'accountId');
      const account = store.getAccount(accountId);
      if (!account || account.projectId !== projectId || account.role !== 'ROBOT') throw new HttpError(404, 'AI 账号不存在', 'ROBOT_NOT_FOUND');
      const apiKey = store.getRobotApiKey(accountId, projectId);
      if (!apiKey) throw new HttpError(409, '该账号创建于可重复查看功能上线前，原 Key 无法恢复，请重置', 'API_KEY_NOT_RECOVERABLE');
      res.json({ apiKey });
    } catch (error) { next(error); }
  });

  app.post('/api/projects/:projectId/accounts/:accountId/api-key/reset', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const apiKey = store.resetRobotApiKey(routeParam(req, 'accountId'), routeParam(req, 'projectId'));
      if (!apiKey) throw new HttpError(404, 'AI 账号不存在', 'ROBOT_NOT_FOUND');
      res.json({ apiKey });
    } catch (error) { next(error); }
  });

  app.get('/api/admin/agents/presence', requireUser(['ADMIN']), (_req, res) => {
    res.json({ onlineAgentIds: [...onlineAgentConnections.keys()] });
  });

  function requireProjectWebhook(projectId: string, webhookId: string) {
    const webhook = store.getWebhook(webhookId);
    if (!webhook || webhook.projectId !== projectId) throw new HttpError(404, '推送配置不存在', 'WEBHOOK_NOT_FOUND');
    return webhook;
  }

  function revealWebhookSigningSecret(projectId: string, webhookId: string): string {
    requireProjectWebhook(projectId, webhookId);
    const encrypted = store.getWebhookSigningSecretEncrypted(webhookId, projectId);
    if (!encrypted) throw new HttpError(404, '推送配置不存在', 'WEBHOOK_NOT_FOUND');
    return decryptSigningSecret(encrypted);
  }

  function assertWebhookRobot(projectId: string, robotId?: string | null) {
    if (!robotId) return;
    const robot = store.getAccount(robotId);
    if (!robot || robot.projectId !== projectId || robot.role !== 'ROBOT') {
      throw new HttpError(400, '指定的机器人不属于该项目', 'INVALID_WEBHOOK_ROBOT');
    }
  }

  app.get('/api/projects/:projectId/webhooks', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      if (!store.getProject(projectId)) throw new HttpError(404, '项目不存在');
      res.json({ webhooks: store.listWebhooks(projectId), eventTypes: WEBHOOK_EVENT_TYPES });
    } catch (error) { next(error); }
  });

  app.post('/api/projects/:projectId/webhooks', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      if (!store.getProject(projectId)) throw new HttpError(404, '项目不存在');
      const input = webhookSchema.parse(req.body);
      try { validateWebhookUrl(input.url); }
      catch (error) { throw new HttpError(400, error instanceof Error ? error.message : 'Webhook URL 无效', 'INVALID_WEBHOOK_URL'); }
      assertWebhookRobot(projectId, input.robotId);
      const signingSecret = createSigningSecret();
      const webhook = store.createWebhook({
        projectId, ...input, signingSecretEncrypted: encryptSigningSecret(signingSecret),
      });
      res.status(201).json({ webhook, signingSecret });
    } catch (error) { next(error); }
  });

  app.patch('/api/projects/:projectId/webhooks/:webhookId', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      const webhookId = routeParam(req, 'webhookId');
      requireProjectWebhook(projectId, webhookId);
      const input = webhookUpdateSchema.parse(req.body);
      if (input.url) {
        try { validateWebhookUrl(input.url); }
        catch (error) { throw new HttpError(400, error instanceof Error ? error.message : 'Webhook URL 无效', 'INVALID_WEBHOOK_URL'); }
      }
      assertWebhookRobot(projectId, input.robotId);
      res.json({ webhook: store.updateWebhook(webhookId, input) });
    } catch (error) { next(error); }
  });

  app.get('/api/projects/:projectId/webhooks/:webhookId/signing-secret', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const signingSecret = revealWebhookSigningSecret(routeParam(req, 'projectId'), routeParam(req, 'webhookId'));
      res.set('Cache-Control', 'no-store').json({ signingSecret });
    } catch (error) { next(error); }
  });

  app.delete('/api/projects/:projectId/webhooks/:webhookId', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      const webhookId = routeParam(req, 'webhookId');
      requireProjectWebhook(projectId, webhookId);
      store.deleteWebhook(webhookId);
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.post('/api/projects/:projectId/webhooks/:webhookId/test', requireUser(['ADMIN']), async (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      const webhook = requireProjectWebhook(projectId, routeParam(req, 'webhookId'));
      if (webhook.status !== 'ACTIVE') throw new HttpError(409, '请先启用推送配置', 'WEBHOOK_DISABLED');
      const result = store.enqueueWebhookEvent({
        projectId, robotId: webhook.robotId, eventType: 'webhook.test', webhookId: webhook.id,
        data: { message: '这是一条测试推送', webhookName: webhook.name },
      });
      const deliveryId = result.deliveryIds[0];
      if (!deliveryId) throw new HttpError(409, '无法创建测试投递', 'WEBHOOK_TEST_NOT_CREATED');
      const delivery = await webhookDispatcher.deliverById(deliveryId);
      res.json({ event: result.event, delivery });
    } catch (error) { next(error); }
  });

  app.get('/api/projects/:projectId/webhooks/:webhookId/deliveries', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      const webhook = requireProjectWebhook(projectId, routeParam(req, 'webhookId'));
      const requestedLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
      const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(Math.trunc(requestedLimit), 1), 200) : 50;
      res.json({ deliveries: store.listWebhookDeliveries(webhook.id, limit) });
    } catch (error) { next(error); }
  });

  app.post('/api/projects/:projectId/webhooks/:webhookId/deliveries/:deliveryId/retry', requireUser(['ADMIN']), async (req, res, next) => {
    try {
      const projectId = routeParam(req, 'projectId');
      const webhook = requireProjectWebhook(projectId, routeParam(req, 'webhookId'));
      const deliveryId = routeParam(req, 'deliveryId');
      const context = store.getWebhookDeliveryContext(deliveryId);
      if (!context || context.webhook.id !== webhook.id) throw new HttpError(404, '投递记录不存在', 'DELIVERY_NOT_FOUND');
      store.retryWebhookDelivery(deliveryId);
      res.json({ delivery: await webhookDispatcher.deliverById(deliveryId) });
    } catch (error) { next(error); }
  });

  function requireProjectAccount(projectId: string, accountId: string): Account {
    const account = store.getAccount(accountId);
    if (!account || account.projectId !== projectId || !['ROBOT', 'AGENT'].includes(account.role)) {
      throw new HttpError(404, '账号不存在', 'ACCOUNT_NOT_FOUND');
    }
    return account;
  }

  app.get('/api/open/projects/:projectId/accounts', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const { role, roleType, roleId, keyword } = z.object({ role: z.enum(['ROBOT', 'AGENT']).optional(), roleType: z.enum(['MEMBER', 'AI']).optional(), roleId: z.string().uuid().optional(), keyword: z.string().trim().max(200).default('') }).strict().parse(req.query);
      const accounts = store.listAccounts(req.project!.id)
        .filter(account => ['ROBOT', 'AGENT'].includes(account.role) && (!role || account.role === role) && (!roleType || account.roleType === roleType)
          && (!roleId || account.roleId === roleId) && (!keyword || [account.username, account.displayName, account.description, account.roleInfo?.name ?? '', account.roleInfo?.description ?? ''].some(value => value.toLowerCase().includes(keyword.toLowerCase()))));
      res.json({ accounts });
    } catch (error) { next(error); }
  });

  app.post('/api/open/projects/:projectId/accounts', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const input = projectAccountSchema.parse(normalizeAccountInput(req.body));
      if (store.getAccountByUsername(input.username)) throw new HttpError(409, '账号已存在', 'ACCOUNT_USERNAME_EXISTS');
      const result = store.createAccount({ projectId: req.project!.id, ...input });
      res.status(201).json(result);
    } catch (error) { next(error); }
  });

  app.get('/api/open/projects/:projectId/accounts/:accountId', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try { res.json({ account: requireProjectAccount(req.project!.id, routeParam(req, 'accountId')) }); }
    catch (error) { next(error); }
  });

  app.patch('/api/open/projects/:projectId/accounts/:accountId', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const current = requireProjectAccount(req.project!.id, routeParam(req, 'accountId'));
      const input = accountUpdateSchema.parse(req.body);
      if (input.password !== undefined && current.role !== 'AGENT') throw new HttpError(400, 'AI 账号不使用登录密码', 'ROBOT_PASSWORD_NOT_ALLOWED');
      const account = store.updateAccount(current.id, req.project!.id, input)!;
      if (input.password !== undefined || input.status === 'DISABLED') {
        store.revokeSessions(account.id);
        io.in(`account:${account.id}`).disconnectSockets(true);
      }
      notifyAccountProfile(account);
      res.json({ account });
    } catch (error) { next(error); }
  });

  // Retain the V1 robot-only routes for existing integrations; new integrations use /accounts.
  app.get('/api/open/projects/:projectId/robots', requireProjectAccess, (req: RequestWithAccount, res) => {
    res.json({ robots: store.listProjectRobots(req.project!.id) });
  });

  app.post('/api/open/projects/:projectId/robots', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const input = projectRobotSchema.parse(req.body);
      if (store.getAccountByUsername(input.username)) throw new HttpError(409, 'AI 账号已存在', 'ROBOT_USERNAME_EXISTS');
      const result = store.createAccount({ projectId: req.project!.id, role: 'ROBOT', ...input });
      res.status(201).json({ robot: result.account, apiKey: result.apiKey });
    } catch (error) { next(error); }
  });

  app.get('/api/open/projects/:projectId/robots/:robotId', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const robot = store.getAccount(routeParam(req, 'robotId'));
      if (!robot || robot.projectId !== req.project!.id || robot.role !== 'ROBOT') throw new HttpError(404, 'AI 账号不存在', 'ROBOT_NOT_FOUND');
      res.json({ robot });
    } catch (error) { next(error); }
  });

  app.patch('/api/open/projects/:projectId/robots/:robotId', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const input = projectRobotUpdateSchema.parse(req.body);
      const robot = store.updateProjectRobot(routeParam(req, 'robotId'), req.project!.id, input);
      if (!robot) throw new HttpError(404, 'AI 账号不存在', 'ROBOT_NOT_FOUND');
      notifyAccountProfile(robot);
      res.json({ robot });
    } catch (error) { next(error); }
  });

  app.get('/api/open/projects/:projectId/webhooks', requireProjectAccess, (req: RequestWithAccount, res) => {
    res.json({ webhooks: store.listWebhooks(req.project!.id), eventTypes: WEBHOOK_EVENT_TYPES });
  });

  app.post('/api/open/projects/:projectId/webhooks', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const input = webhookSchema.parse(req.body);
      try { validateWebhookUrl(input.url); }
      catch (error) { throw new HttpError(400, error instanceof Error ? error.message : 'Webhook URL 无效', 'INVALID_WEBHOOK_URL'); }
      assertWebhookRobot(req.project!.id, input.robotId);
      const signingSecret = createSigningSecret();
      const webhook = store.createWebhook({
        projectId: req.project!.id, ...input, signingSecretEncrypted: encryptSigningSecret(signingSecret),
      });
      res.status(201).json({ webhook, signingSecret });
    } catch (error) { next(error); }
  });

  app.get('/api/open/projects/:projectId/webhooks/:webhookId', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const webhook = store.getWebhook(routeParam(req, 'webhookId'));
      if (!webhook || webhook.projectId !== req.project!.id) throw new HttpError(404, '推送配置不存在', 'WEBHOOK_NOT_FOUND');
      res.json({ webhook });
    } catch (error) { next(error); }
  });

  app.patch('/api/open/projects/:projectId/webhooks/:webhookId', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const webhookId = routeParam(req, 'webhookId');
      const current = store.getWebhook(webhookId);
      if (!current || current.projectId !== req.project!.id) throw new HttpError(404, '推送配置不存在', 'WEBHOOK_NOT_FOUND');
      const input = webhookUpdateSchema.parse(req.body);
      if (input.url) {
        try { validateWebhookUrl(input.url); }
        catch (error) { throw new HttpError(400, error instanceof Error ? error.message : 'Webhook URL 无效', 'INVALID_WEBHOOK_URL'); }
      }
      assertWebhookRobot(req.project!.id, input.robotId);
      res.json({ webhook: store.updateWebhook(webhookId, input) });
    } catch (error) { next(error); }
  });

  app.get('/api/open/projects/:projectId/webhooks/:webhookId/signing-secret', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const signingSecret = revealWebhookSigningSecret(req.project!.id, routeParam(req, 'webhookId'));
      res.set('Cache-Control', 'no-store').json({ signingSecret });
    } catch (error) { next(error); }
  });

  app.delete('/api/open/projects/:projectId/webhooks/:webhookId', requireProjectAccess, (req: RequestWithAccount, res, next) => {
    try {
      const webhookId = routeParam(req, 'webhookId');
      requireProjectWebhook(req.project!.id, webhookId);
      if (!store.deleteWebhook(webhookId)) throw new HttpError(404, '推送配置不存在', 'WEBHOOK_NOT_FOUND');
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.get('/api/admin/tickets', requireUser(['ADMIN']), (req, res) => {
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    res.json({ tickets: store.listTickets({ projectId }) });
  });

  function notifyTicketCreated(ticket: Ticket) {
    emitTicketEvent('ticket.created', ticket);
  }

  function accountDirectory(projectId: string, query: unknown, viewer: Account) {
    const input = z.object({ keyword: z.string().trim().max(200).default(''), role: z.enum(['ROBOT', 'AGENT']).optional(), roleType: z.enum(['MEMBER', 'AI']).optional(), roleId: z.string().uuid().optional() }).parse(query);
    const project = store.getProject(projectId);
    if (!project || project.status !== 'ACTIVE') throw new HttpError(403, '项目不可用', 'PROJECT_DISABLED');
    const keyword = input.keyword.toLowerCase();
    const role = input.roleType ? input.roleType === 'AI' ? 'ROBOT' : 'AGENT' : input.role;
    if (input.roleType && input.role && role !== input.role) throw new HttpError(400, '角色类型字段不一致', 'ROLE_TYPE_MISMATCH');
    const allowed = (kind: string) => hasPermission(viewer, kind === 'ROBOT' ? 'directory.ai' : 'directory.member');
    if (role && !allowed(role)) throw new HttpError(403, '当前角色没有搜索该类型账号的权限', 'PERMISSION_DENIED');
    if (!role && !allowed('AGENT') && !allowed('ROBOT')) throw new HttpError(403, '当前角色没有搜索账号的权限', 'PERMISSION_DENIED');
    return store.listAccounts(projectId).filter(account => account.status === 'ACTIVE' && ['ROBOT', 'AGENT'].includes(account.role)
      && account.id !== viewer.id && allowed(account.role) && (!role || role === account.role) && (!input.roleId || input.roleId === account.roleId)
      && (canReceive(account, 'CHAT') || canReceive(account, 'APPROVAL'))
      && (!keyword || [account.username, account.displayName, account.description, account.roleInfo?.name ?? '', account.roleInfo?.description ?? ''].some(value => value.toLowerCase().includes(keyword))))
      .map(({ id, projectId, username, displayName, description, role, avatarUrl, avatarColor, roleType, roleId, roleInfo, capabilities }) => ({ id, projectId, username, displayName, description, role, avatarUrl, avatarColor, roleType, roleId, roleInfo, capabilities }));
  }

  app.get('/api/ai/projects/:projectId/accounts', requireRobot, (req: RequestWithAccount, res, next) => {
    try {
      if (req.account!.projectId !== routeParam(req, 'projectId')) throw new HttpError(403, '无权查询其他项目', 'FORBIDDEN');
      res.json({ accounts: accountDirectory(req.account!.projectId!, req.query, req.account!) });
    } catch (error) { next(error); }
  });

  app.get('/api/ai/tickets', requireRobot, (req: RequestWithAccount, res, next) => {
    try {
      requirePermission(req.account!, 'ai.read');
      const input = z.object({ direction: z.enum(['incoming', 'outgoing']).optional(), status: z.enum(['WAITING', 'PROCESSING', 'CLOSED_MANUAL', 'CLOSED_TIMEOUT', 'CLOSED']).optional(),
        keyword: z.string().trim().max(200).default(''), page: z.coerce.number().int().min(1).max(1000000).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(10) }).parse(req.query);
      res.json(store.listAiTicketPage({ ...input, projectId: req.account!.projectId!, robotId: req.account!.id }));
    } catch (error) { next(error); }
  });

  app.post('/api/ai/projects/:projectId/tickets', requireRobot, (req: RequestWithAccount, res, next) => {
    try {
      const robot = req.account!;
      if (robot.projectId !== routeParam(req, 'projectId')) throw new HttpError(403, 'API Key 不属于该项目');
      const input = ticketSchema.parse(req.body);
      requireFileSend(robot, input.attachmentIds);
      const result = store.createTicket({ projectId: robot.projectId, robotId: robot.id, ...input, idempotencyKey: requestKey(req) });
      notifyTicketCreated(result.ticket);
      res.status(201).json(result);
    } catch (error) { next(error); }
  });

  app.get('/api/ai/tickets/:ticketId/messages', requireRobot, (req: RequestWithAccount, res, next) => {
    try {
      const ticket = assertTicketAccess(store.getTicket(routeParam(req, 'ticketId')), req.account!);
      res.json({ ticket, messages: store.listMessages(ticket.id) });
    } catch (error) { next(error); }
  });

  app.post('/api/ai/tickets/:ticketId/messages', requireRobot, (req: RequestWithAccount, res, next) => {
    try {
      const ticket = assertTicketAccess(store.getTicket(routeParam(req, 'ticketId')), req.account!);
      if (ticket.type === 'APPROVAL' && ticket.initiatorId !== req.account!.id) throw new HttpError(409, '接收方须提交审批结论', 'APPROVAL_DECISION_REQUIRED');
      requirePermission(req.account!, ticket.type === 'APPROVAL' ? 'ai.context' : 'ai.reply');
      const input = messageSchema.parse(req.body);
      requireFileSend(req.account!, input.attachmentIds);
      res.status(201).json(addTicketMessage(ticket, req.account!, input, requestKey(req)));
    } catch (error) { next(error); }
  });

  app.post('/api/ai/tickets/:ticketId/decision', requireRobot, (req: RequestWithAccount, res, next) => {
    try {
      requirePermission(req.account!, 'ai.decide');
      const ticket = assertTicketAccess(store.getTicket(routeParam(req, 'ticketId')), req.account!);
      const input = z.object({ option: z.string().trim().min(1).max(200), input: z.string().trim().max(2000).default(''), metadata: metadataSchema, attachmentIds: attachmentIdsSchema }).strict().parse(req.body);
      requireFileSend(req.account!, input.attachmentIds);
      if (ticket.targetAccountId !== req.account!.id || ticket.assigneeId !== req.account!.id) throw new HttpError(403, '仅指定接收 AI 可审批', 'FORBIDDEN');
      const result = store.decideTicket(ticket.id, req.account!, input.option, input.input, input.attachmentIds, requestKey(req), input.metadata);
      if (!result) throw new HttpError(409, '当前工单无法提交审批', 'DECISION_CONFLICT');
      emitTicketEvent('message.created', result.ticket, result);
      emitTicketEvent('ticket.closed', result.ticket);
      res.json(result);
    } catch (error) { next(error); }
  });

  app.post('/api/ai/tickets/:ticketId/close', requireRobot, (req: RequestWithAccount, res, next) => {
    try {
      requirePermission(req.account!, 'ai.close');
      const input = closeTicketSchema.parse(req.body);
      const ticket = assertTicketAccess(store.getTicket(routeParam(req, 'ticketId')), req.account!);
      if (ticket.status === 'CLOSED_MANUAL' || ticket.status === 'CLOSED_TIMEOUT') {
        return res.json({ ticket, alreadyClosed: true });
      }
      const result = store.closeTicketByRobotWithMessage({
        ticketId: ticket.id,
        robotId: req.account!.id,
        senderName: req.account!.displayName,
        content: input.message,
        metadata: input.metadata,
      });
      if (!result) {
        const current = assertTicketAccess(store.getTicket(ticket.id), req.account!);
        if (current.status === 'CLOSED_MANUAL' || current.status === 'CLOSED_TIMEOUT') {
          return res.json({ ticket: current, alreadyClosed: true });
        }
        throw new HttpError(409, '工单无法结束', 'TICKET_CLOSE_CONFLICT');
      }
      emitTicketEvent('message.created', result.ticket, result);
      emitTicketEvent('ticket.closed', result.ticket);
      return res.json({ ...result, alreadyClosed: false });
    } catch (error) { return next(error); }
  });

  function operatorProject(account: Account, requestedProject?: string): string | undefined {
    if (account.role === 'AGENT') {
      if (!account.projectId || (requestedProject && requestedProject !== account.projectId)) throw new HttpError(403, '无权访问该项目', 'FORBIDDEN');
      return account.projectId!;
    }
    if (requestedProject && !store.getProject(requestedProject)) throw new HttpError(404, '项目不存在', 'PROJECT_NOT_FOUND');
    return requestedProject;
  }

  app.get('/api/collaboration/accounts', requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
    try {
      requirePermission(req.account!, 'ticket.create');
      const { projectId: requested, ...input } = accountDirectoryPageSchema.extend({ projectId: z.string().uuid().optional(), role: z.literal('ROBOT').optional() }).parse(req.query);
      const projectId = operatorProject(req.account!, requested);
      if (!projectId) throw new HttpError(400, '请选择项目', 'PROJECT_REQUIRED');
      if (store.getProject(projectId)?.status !== 'ACTIVE') throw new HttpError(403, '项目不可用', 'PROJECT_DISABLED');
      const result = store.listAccountDirectoryPage({ ...input, role: 'ROBOT', ticketType: 'CHAT', projectId, excludeIds: [req.account!.id] });
      res.json({ ...result, accounts: result.accounts.map(account => ({ ...account, projectId })) });
    } catch (error) { next(error); }
  });

  app.post('/api/tickets', requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
    try {
      requirePermission(req.account!, 'ticket.create');
      const input = z.object({ projectId: z.string().uuid().optional(), targetAccountId: z.string().uuid(), title: ticketSchema.shape.title,
        content: ticketSchema.shape.content, metadata: metadataSchema, attachmentIds: attachmentIdsSchema, type: z.literal('CHAT').default('CHAT') }).strict().parse(req.body);
      const projectId = operatorProject(req.account!, input.projectId);
      if (!projectId) throw new HttpError(400, '请选择项目', 'PROJECT_REQUIRED');
      requireFileSend(req.account!, input.attachmentIds);
      const result = store.createTicket({ ...input, projectId, robotId: input.targetAccountId, initiatorId: req.account!.id, idempotencyKey: requestKey(req) });
      notifyTicketCreated(result.ticket);
      res.status(201).json(result);
    } catch (error) { next(error); }
  });

  app.get('/api/tickets', requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
    try {
      const account = req.account!;
      const input = z.object({
        scope: z.enum(['all', 'waiting', 'processing', 'closed']).default('waiting'),
        page: z.coerce.number().int().min(1).max(1000000).default(1),
        pageSize: z.coerce.number().int().min(1).max(50).default(10),
        keyword: z.string().trim().max(200).default(''),
        status: z.enum(['CLOSED_MANUAL', 'CLOSED_TIMEOUT']).optional(),
        projectId: z.string().uuid().optional(),
      }).parse(req.query);
      if (input.status && input.scope !== 'closed') throw new HttpError(400, '结束类型筛选仅适用于已结束工单');
      res.json(store.listAgentTicketPage({ ...input, projectId: operatorProject(account, input.projectId), agentId: account.id }));
    } catch (error) { next(error); }
  });

  app.get('/api/tickets/:ticketId', requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
    try {
      const ticket = assertTicketAccess(store.getTicket(routeParam(req, 'ticketId')), req.account!);
      res.json({ ticket: store.getTicketView(ticket.id)!, messages: store.listMessages(ticket.id) });
    } catch (error) { next(error); }
  });

  app.post('/api/tickets/:ticketId/accept', requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
    const agent = req.account!;
    const before = store.getTicket(routeParam(req, 'ticketId'));
    try {
      if (!before || (agent.role !== 'ADMIN' && before.projectId !== agent.projectId)) throw new HttpError(404, '工单不存在');
      requirePermission(agent, before.type === 'CHAT' ? 'chat.accept' : 'approval.accept');
      if (!before.assigneeId) requirePermission(agent, 'public.read');
      const ticket = store.acceptTicket(before.id, agent.id);
      if (!ticket) throw new HttpError(409, '工单已由其他企业成员开始处理', 'TICKET_ALREADY_ACCEPTED');
      store.enqueueWebhookEvent({
        projectId: ticket.projectId, ticketId: ticket.id, robotId: ticket.robotId, eventType: 'ticket.processing',
        data: { ticket, agent: { id: agent.id, displayName: agent.displayName } },
      });
      emitTicketEvent('ticket.accepted', ticket);
      res.json({ ticket });
    } catch (error) { next(error); }
  });

  app.post('/api/tickets/:ticketId/messages', requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
    try {
      requirePermission(req.account!, 'chat.reply');
      const ticket = assertTicketAccess(store.getTicket(routeParam(req, 'ticketId')), req.account!);
      if (ticket.assigneeId !== req.account!.id && ticket.initiatorId !== req.account!.id) throw new HttpError(403, '仅工单参与者可以回复');
      if (ticket.type === 'APPROVAL') throw new HttpError(409, '请通过审批卡片提交处理结果', 'APPROVAL_DECISION_REQUIRED');
      const input = messageSchema.parse(req.body);
      requireFileSend(req.account!, input.attachmentIds);
      res.status(201).json(addTicketMessage(ticket, req.account!, input, requestKey(req)));
    } catch (error) { next(error); }
  });

  app.get('/api/agents', requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
    try {
      requirePermission(req.account!, 'transfer.member');
      const { projectId: requestedProject } = z.object({ projectId: z.string().uuid().optional() }).parse(req.query);
      const projectId = operatorProject(req.account!, requestedProject);
      if (!projectId) throw new HttpError(400, '请选择工单所属项目', 'PROJECT_REQUIRED');
      res.json({ agents: store.listAccounts(projectId).filter(account => account.role === 'AGENT' && account.status === 'ACTIVE' && account.id !== req.account!.id) });
    } catch (error) { next(error); }
  });

  app.get('/api/tickets/:ticketId/transfer-targets', requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
    try {
      const ticket = assertTicketAccess(store.getTicket(routeParam(req, 'ticketId')), req.account!);
      if (ticket.status !== 'PROCESSING' || ticket.assigneeId !== req.account!.id) throw new HttpError(409, '仅当前处理企业成员可以转单', 'TICKET_ROUTE_CONFLICT');
      const input = accountDirectoryPageSchema.extend({ role: z.enum(['ROBOT', 'AGENT']).optional() }).parse(req.query);
      const allowedRoles = (['AGENT', 'ROBOT'] as const).filter(role => hasPermission(req.account!, role === 'AGENT' ? 'transfer.member' : 'transfer.ai'));
      if (!allowedRoles.length || (input.role && !allowedRoles.includes(input.role))) throw new HttpError(403, '当前角色没有该转单权限', 'PERMISSION_DENIED');
      res.json(store.listAccountDirectoryPage({ ...input, allowedRoles, ticketType: ticket.type, projectId: ticket.projectId, excludeIds: [req.account!.id, ticket.initiatorId] }));
    } catch (error) { next(error); }
  });

  for (const action of ['transfer', 'release'] as const) {
    app.post(`/api/tickets/:ticketId/${action}`, requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
      try {
        const ticket = assertTicketAccess(store.getTicket(routeParam(req, 'ticketId')), req.account!);
        let target: Account | null = null;
        if (action === 'transfer') {
          const input = z.object({ targetAccountId: z.string().uuid().optional(), agentId: z.string().uuid().optional() }).strict()
            .refine(value => Boolean(value.targetAccountId) !== Boolean(value.agentId), '请选择一个转单账号').parse(req.body);
          target = store.getAccount(input.targetAccountId ?? input.agentId!);
          if (!target || !['AGENT', 'ROBOT'].includes(target.role) || target.status !== 'ACTIVE' || target.projectId !== ticket.projectId
            || target.id === req.account!.id || target.id === ticket.initiatorId) throw new HttpError(400, '请选择同项目其他正常企业成员或 AI，不能转回发起账号', 'INVALID_TRANSFER_TARGET');
          requirePermission(req.account!, target.role === 'ROBOT' ? 'transfer.ai' : 'transfer.member');
          if (!canReceive(target, ticket.type)) throw new HttpError(409, '接收账号未开启该类型工单的处理权限', 'TARGET_PERMISSION_DENIED');
        }
        if (action === 'release') requirePermission(req.account!, 'ticket.release');
        const result = store.routeTicket(ticket.id, req.account!, target);
        if (!result) throw new HttpError(409, '仅当前处理企业成员可以转单或释放处理中工单', 'TICKET_ROUTE_CONFLICT');
        io.in(`ticket:${ticket.id}`).socketsLeave(`ticket:${ticket.id}`);
        emitTicketEvent('ticket.updated', result.ticket, result.ticket, req.account!.id);
        res.json(result);
      } catch (error) { next(error); }
    });
  }

  app.post('/api/tickets/:ticketId/decision', requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
    try {
      requirePermission(req.account!, 'approval.decide');
      const ticket = assertTicketAccess(store.getTicket(routeParam(req, 'ticketId')), req.account!);
      const input = z.object({ option: z.string().trim().min(1, '必须选择一项审批选项').max(200), input: z.string().trim().max(2000).default(''), metadata: metadataSchema, attachmentIds: attachmentIdsSchema }).strict().parse(req.body);
      requireFileSend(req.account!, input.attachmentIds);
      const result = store.decideTicket(ticket.id, req.account!, input.option, input.input, input.attachmentIds, requestKey(req), input.metadata);
      if (!result) throw new HttpError(409, '当前工单无法提交审批', 'DECISION_CONFLICT');
      emitTicketEvent('message.created', result.ticket, result);
      emitTicketEvent('ticket.closed', result.ticket);
      res.json(result);
    } catch (error) { next(error); }
  });

  app.post('/api/tickets/:ticketId/close', requireUser(['AGENT', 'ADMIN']), (req: RequestWithAccount, res, next) => {
    try {
      requirePermission(req.account!, 'ticket.close');
      const ticket = assertTicketAccess(store.getTicket(routeParam(req, 'ticketId')), req.account!);
      const closed = ticket.initiatorId === req.account!.id ? store.closeTicketByInitiator(ticket.id, req.account!.id)
        : store.closeTicket(ticket.id, 'CLOSED_MANUAL', '企业成员主动结束', req.account!.id);
      if (!closed) throw new HttpError(409, '工单已结束', 'TICKET_CLOSED');
      emitTicketEvent('ticket.closed', closed);
      res.json({ ticket: closed });
    } catch (error) { next(error); }
  });

  io.use((socket, next) => {
    const token = typeof socket.handshake.auth.token === 'string' ? socket.handshake.auth.token : '';
    const account = store.accountBySession(token);
    if (!account) return next(new Error('unauthorized'));
    socket.data.account = account;
    next();
  });

  io.on('connection', socket => {
    const account = socket.data.account as Account;
    socket.join(`account:${account.id}`);
    if (account.projectId) socket.join(`project:${account.projectId}`);
    if (account.role === 'ADMIN') socket.join('admins');
    if (account.role === 'AGENT') {
      const connectionCount = (onlineAgentConnections.get(account.id) ?? 0) + 1;
      onlineAgentConnections.set(account.id, connectionCount);
      if (connectionCount === 1) io.to('admins').emit('agent.presence', { agentId: account.id, online: true });
    }
    socket.on('ticket.join', (ticketId: string) => {
      const ticket = store.getTicket(ticketId);
      const current = store.getAccount(account.id);
      if (ticket && current && canReadTicket(current, ticket)) {
        socket.join(`ticket:${ticketId}`);
      }
    });
    socket.on('disconnect', () => {
      if (account.role !== 'AGENT') return;
      const remaining = Math.max(0, (onlineAgentConnections.get(account.id) ?? 1) - 1);
      if (remaining > 0) onlineAgentConnections.set(account.id, remaining);
      else {
        onlineAgentConnections.delete(account.id);
        io.to('admins').emit('agent.presence', { agentId: account.id, online: false });
      }
    });
  });

  app.use(['/api/memory', '/api/admin/memory'], memoryErrorHandler);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof MemoryError) return res.status(error.status).json({ code: error.code, message: error.message });
    if (error instanceof FileError) return res.status(error.status).json({ code: error.code, message: error.message });
    if (error instanceof RoleError) return res.status(error.status).json({ code: error.code, message: error.message });
    if (error instanceof BusinessError) return res.status(409).json({ code: error.code, message: error.message });
    if (error instanceof ZodError) return res.status(400).json({ code: 'VALIDATION_ERROR', message: error.issues[0]?.message ?? '请求参数错误', issues: error.issues });
    if (error instanceof HttpError) return res.status(error.status).json({ code: error.code, message: error.message });
    const message = error instanceof Error ? error.message : '服务器内部错误';
    console.error(error);
    res.status(500).json({ code: 'INTERNAL_ERROR', message });
  });

  const sweepInterval = setInterval(() => {
    for (const ticket of store.closeExpiredTickets()) {
      emitTicketEvent('ticket.closed', ticket);
    }
  }, Number(process.env.TICKET_SWEEP_INTERVAL_MS ?? 5000));
  sweepInterval.unref();

  const webhookInterval = setInterval(() => {
    void webhookDispatcher.dispatchDue().catch(error => console.error('[webhook] delivery sweep failed', error));
  }, Number(process.env.WEBHOOK_DISPATCH_INTERVAL_MS ?? 2000));
  webhookInterval.unref();

  const fileCleanupInterval = setInterval(() => { void fileStorage.clean().catch(error => console.error('[files] cleanup failed', error)); }, 60000);
  fileCleanupInterval.unref();

  return { app, httpServer, io, store, webhookDispatcher, fileStorage, memoryService };
}
