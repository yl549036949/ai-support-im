import type { Express, Request, RequestHandler } from 'express';
import { z } from 'zod';
import type { Store } from './db.js';
import type { FileStorage } from './file-storage.js';
import { FileError, FILE_FORMATS, publicFile, type StoredFile } from './files.js';
import type { Account, Ticket } from './types.js';

type AuthRequest = Request & { account?: Account };
export function registerFileRoutes({ app, store, storage, requireUser, requireRobot, requirePermission, assertTicketAccess }: {
  app: Express; store: Store; storage: FileStorage;
  requireUser: (roles: Account['role'][]) => RequestHandler; requireRobot: RequestHandler;
  requirePermission: (account: Account, permission: string) => void;
  assertTicketAccess: (ticket: Ticket | null, account: Account) => Ticket;
}) {
  app.get('/api/settings/files', requireUser(['ADMIN']), (_req, res) => res.json({ settings: store.files.settings(), usage: store.files.usage(), formats: store.files.policy().formats }));
  app.patch('/api/settings/files', requireUser(['ADMIN']), (req, res, next) => {
    try {
      const input = z.object({ maxFileSizeMb: z.number().int().min(1).max(500), maxFilesPerMessage: z.number().int().min(1).max(10),
        totalQuotaMb: z.number().int().min(1).max(1048576), allowedExtensions: z.array(z.string()).min(1).max(FILE_FORMATS.length)
          .refine(values => values.every(value => FILE_FORMATS.some(item => item[0] === value)), '包含不支持的文件格式') }).strict().parse(req.body);
      res.json({ settings: store.files.updateSettings(input), usage: store.files.usage() });
    } catch (error) { next(error); }
  });
  function assertFileRead(id: string, account: Account): StoredFile {
    requirePermission(account, 'file.download');
    const file = store.files.get(id);
    if (!file || (account.role !== 'ADMIN' && account.projectId !== file.projectId)) throw new FileError(404, 'FILE_NOT_FOUND', '文件不存在');
    if (file.state === 'BOUND') assertTicketAccess(store.getTicket(store.files.ticketId(file)!), account);
    else if (file.ownerId !== account.id) throw new FileError(404, 'FILE_NOT_FOUND', '文件不存在');
    else if (file.state !== 'READY') throw new FileError(409, 'FILE_NOT_READY', '文件尚未上传完成');
    if (file.expiresAt && file.expiresAt <= new Date().toISOString()) throw new FileError(410, 'FILE_EXPIRED', '临时文件已过期');
    return file;
  }
  for (const ai of [false, true]) {
    const prefix = ai ? '/api/ai' : '/api', authenticate = ai ? requireRobot : requireUser(['ADMIN', 'AGENT']);
    app.get(`${prefix}/files/policy`, authenticate, (_req, res) => res.json({ policy: store.files.policy() }));
    app.post(`${prefix}/projects/:projectId/files`, authenticate, async (req: AuthRequest, res, next) => {
      try {
        const account = req.account!, projectId = String(req.params.projectId), project = store.getProject(projectId);
        requirePermission(account, 'file.send');
        if (!project || project.status !== 'ACTIVE' || (account.role !== 'ADMIN' && account.projectId !== projectId)) throw new FileError(403, 'FORBIDDEN', '无权向该项目上传文件');
        const key = z.string().trim().min(1).max(128).optional().parse(req.header('Idempotency-Key'));
        const result = await storage.upload(req, projectId, account.id, key, file => { if (file.state === 'BOUND') assertFileRead(file.id, account); });
        res.status(result.replay ? 200 : 201).json({ file: publicFile(result.file), replayed: result.replay });
      } catch (error) { next(error); }
    });
    app.get(`${prefix}/files/:fileId/download`, authenticate, (req: AuthRequest, res, next) => {
      try {
        const file = assertFileRead(String(req.params.fileId), req.account!);
        res.download(storage.path(file.storageKey), file.name, { headers: { 'Content-Type': file.mimeType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' } }, error => {
          if (error && !res.headersSent) next(new FileError(404, 'FILE_UNAVAILABLE', '文件暂不可下载，请联系管理员'));
          else if (error) res.destroy();
        });
      } catch (error) { next(error); }
    });
    app.delete(`${prefix}/files/:fileId`, authenticate, async (req: AuthRequest, res, next) => {
      try {
        const file = store.files.get(String(req.params.fileId));
        if (!file || file.ownerId !== req.account!.id) throw new FileError(404, 'FILE_NOT_FOUND', '文件不存在');
        store.files.discard(file.id, req.account!.id); await storage.clean(); res.status(204).end();
      } catch (error) { next(error); }
    });
  }
}
