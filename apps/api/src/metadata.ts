import { z } from 'zod';
import type { MessageMetadata } from './types.js';

export const MAX_METADATA_BYTES = 16 * 1024;

function encode(value: MessageMetadata): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (['undefined', 'function', 'symbol', 'bigint'].includes(typeof item)
      || (typeof item === 'number' && !Number.isFinite(item))) throw new Error('Invalid JSON value');
    return item;
  });
}

// Keep the parsed JSON object intact: object/record schemas can strip custom keys.
export const metadataSchema = z.custom<MessageMetadata>(
  value => value !== null && typeof value === 'object' && !Array.isArray(value),
  'metadata 必须为 JSON 对象',
).superRefine((value, context) => {
  try {
    if (Buffer.byteLength(encode(value), 'utf8') > MAX_METADATA_BYTES) {
      context.addIssue({ code: 'custom', message: 'metadata 序列化后的 JSON 不能超过 16 KB（16384 字节）' });
    }
  } catch {
    context.addIssue({ code: 'custom', message: 'metadata 必须为可序列化的 JSON 对象' });
  }
}).nullable().optional();

export function serializeMetadata(value: MessageMetadata | null | undefined): string | null {
  const metadata = metadataSchema.parse(value);
  return metadata == null ? null : encode(metadata);
}
