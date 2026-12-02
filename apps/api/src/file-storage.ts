import { createWriteStream } from 'node:fs';
import { mkdir, open, statfs, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Request } from 'express';
import Busboy from 'busboy';
import yauzl from 'yauzl';
import { FileError, FileStore, FILE_FORMATS, MEBIBYTE, type StoredFile } from './files.js';

const textFormats = new Set(['md', 'markdown', 'txt', 'log', 'csv', 'tsv']);
const oleFormats = new Set(['doc', 'xls', 'ppt', 'wps', 'et', 'dps']);

async function checkArchive(path: string, extension: string) {
  const names = new Set<string>(); let mimetype = '';
  await new Promise<void>((done, fail) => {
    yauzl.open(path, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error || !zip) return fail(new FileError(400, 'INVALID_FILE_CONTENT', '文件不是有效的办公文档'));
      const reject = () => { zip.close(); fail(new FileError(400, 'INVALID_FILE_CONTENT', '办公文档结构不符合允许的格式')); };
      let count = 0, expanded = 0;
      zip.on('error', reject);
      zip.on('entry', (entry: yauzl.Entry) => {
        count++; expanded += entry.uncompressedSize;
        if (count > 20000 || expanded > 1024 * MEBIBYTE || (entry.generalPurposeBitFlag & 1) || /(?:^|\/)\.\.(?:\/|$)|\\|vbaProject\.bin/i.test(entry.fileName)) return reject();
        names.add(entry.fileName);
        if (entry.fileName === 'mimetype') {
          if (entry.uncompressedSize > 256) return reject();
          zip.openReadStream(entry, (readError, stream) => {
            if (readError || !stream) return reject();
            stream.on('data', chunk => { mimetype += chunk.toString('utf8'); });
            stream.on('error', reject); stream.on('end', () => zip.readEntry());
          });
        } else zip.readEntry();
      });
      zip.on('end', () => done()); zip.readEntry();
    });
  });
  const office: Record<string, string> = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };
  const odf: Record<string, string> = { odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation' };
  if (office[extension] ? !names.has(office[extension]) || !names.has('[Content_Types].xml')
    : !names.has('content.xml') || mimetype.trim() !== odf[extension]) throw new FileError(400, 'INVALID_FILE_CONTENT', '文件内容与扩展名不一致');
}

async function validateContent(path: string, extension: string) {
  const handle = await open(path, 'r');
  const bytes = Buffer.alloc(65536); let length = 0;
  try { length = (await handle.read(bytes, 0, bytes.length, 0)).bytesRead; } finally { await handle.close(); }
  const sample = bytes.subarray(0, length);
  const hex = sample.subarray(0, 12).toString('hex');
  let valid = true;
  if (textFormats.has(extension)) {
    const utf16 = hex.startsWith('fffe') || hex.startsWith('feff');
    valid = utf16 || (!sample.includes(0) && !hex.startsWith('4d5a') && !hex.startsWith('504b0304') && !hex.startsWith('d0cf11e0'));
    if (valid && !utf16) {
      try { new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: true }); }
      catch { try { new TextDecoder('gb18030', { fatal: true }).decode(sample, { stream: true }); } catch { valid = false; } }
    }
  } else if (oleFormats.has(extension)) valid = hex.startsWith('d0cf11e0a1b11ae1');
  else if (extension === 'pdf') valid = sample.subarray(0, 5).toString() === '%PDF-';
  else if (extension === 'rtf') valid = sample.toString('ascii', 0, 16).trimStart().startsWith('{\\rtf');
  else if (extension === 'png') valid = hex.startsWith('89504e470d0a1a0a');
  else if (extension === 'jpg' || extension === 'jpeg') valid = hex.startsWith('ffd8ff');
  else if (extension === 'webp') valid = sample.toString('ascii', 0, 4) === 'RIFF' && sample.toString('ascii', 8, 12) === 'WEBP';
  else { await checkArchive(path, extension); return; }
  if (!valid) throw new FileError(400, 'INVALID_FILE_CONTENT', '文件内容与所选文件格式不一致');
}

export class FileStorage {
  readonly directory: string;
  private cleaning = false;
  constructor(private readonly files: FileStore, directory: string) { this.directory = resolve(directory); }
  path(key: string) {
    if (!/^[a-f0-9-]{36}$/.test(key)) throw new FileError(400, 'INVALID_FILE_KEY', '文件标识无效');
    return join(this.directory, key.slice(0, 2), key);
  }
  async upload(req: Request, projectId: string, ownerId: string, key?: string, canReplay?: (file: StoredFile) => void) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const policy = this.files.settings(), maxBytes = policy.maxFileSizeMb * MEBIBYTE;
    const available = await statfs(this.directory);
    if (available.bavail * available.bsize < maxBytes + 16 * MEBIBYTE) throw new FileError(507, 'FILE_DISK_FULL', '服务器可用存储空间不足');
    const reservation = this.files.reserve(projectId, ownerId, key);
    if (reservation.replay) { canReplay?.(reservation.file); req.resume(); return reservation; }
    const path = this.path(reservation.file.storageKey);
    let writing: Promise<void> | undefined, failure: unknown, filename = '', extension = '', mimeType = '', size = 0;
    const digest = createHash('sha256');
    let parser: ReturnType<typeof Busboy> | undefined;
    const abort = () => { parser?.destroy(new FileError(400, 'UPLOAD_INTERRUPTED', '上传已中断，请重试')); };
    try {
      await mkdir(join(this.directory, reservation.file.storageKey.slice(0, 2)), { recursive: true, mode: 0o700 });
      parser = Busboy({ headers: req.headers, defParamCharset: 'utf8', limits: { fileSize: maxBytes + 1, files: 1, fields: 0, parts: 2 } });
      parser.on('file', (field, stream, info) => {
        filename = (info.filename ?? '').normalize('NFC').replace(/[\\/\x00-\x1f\x7f:]/g, '_').slice(0, 180);
        extension = filename.split('.').at(-1)?.toLowerCase() ?? '';
        const format = FILE_FORMATS.find(item => item[0] === extension);
        if (field !== 'file' || !filename || !format || !policy.allowedExtensions.includes(extension)) {
          failure = new FileError(400, 'FILE_TYPE_NOT_ALLOWED', '该文件格式暂不支持'); stream.resume(); return;
        }
        mimeType = format[2];
        stream.on('limit', () => { failure = new FileError(413, 'FILE_TOO_LARGE', `单文件不能超过 ${policy.maxFileSizeMb} MB`); });
        const monitor = new Transform({ transform(chunk: Buffer, _encoding, callback) { size += chunk.length; digest.update(chunk); callback(null, chunk); } });
        writing = pipeline(stream, monitor, createWriteStream(path, { flags: 'wx', mode: 0o600 })).catch(error => { failure ??= error; });
      });
      for (const event of ['filesLimit', 'fieldsLimit', 'partsLimit'] as const) parser.on(event, () => { failure = new FileError(400, 'INVALID_UPLOAD', '每次上传只允许一个 file 文件字段'); });
      req.once('aborted', abort);
      await new Promise<void>((done, reject) => { parser!.once('error', reject); parser!.once('finish', done); req.pipe(parser!); });
      await writing;
      if (failure) throw failure;
      if (!writing || size === 0) throw new FileError(400, 'EMPTY_FILE', '请选择非空文件');
      await validateContent(path, extension);
      const file = this.files.finish(reservation.file.id, { name: filename, extension, mimeType, size, sha256: digest.digest('hex') });
      return { file, replay: false };
    } catch (error) {
      parser?.destroy();
      await writing;
      this.files.discard(reservation.file.id);
      await this.clean();
      if (error instanceof FileError) throw error;
      throw new FileError(400, 'UPLOAD_FAILED', '文件上传失败，请检查文件或重试');
    } finally { req.off('aborted', abort); }
  }
  async clean() {
    if (this.cleaning) return;
    this.cleaning = true;
    try {
      this.files.expire();
      for (const key of this.files.pendingDeletions()) {
        try { await unlink(this.path(key)); this.files.deleted(key); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') this.files.deleted(key);
          else this.files.deletionFailed(key, error instanceof Error ? error.message : String(error));
        }
      }
    } finally { this.cleaning = false; }
  }
}
