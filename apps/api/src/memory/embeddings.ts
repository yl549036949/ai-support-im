import { embeddingBaseUrl, type EmbeddingSettings } from './providers.js';
import { MemoryError } from './store.js';

// Mem0's public model-instance extension. Validate before values reach Float32 storage.
export class EmbeddingModel {
  private dimension: number | null;
  constructor(private settings: EmbeddingSettings, private notify: (texts: string[], error?: MemoryError) => void = () => {}, private fetchImpl: typeof fetch = fetch) {
    this.dimension = settings.dimensions;
  }
  async embedQuery(text: string): Promise<number[]> { return (await this.request([text], false))[0]!; }
  async embedDocuments(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    // Ten also fits the named providers with smaller batch limits.
    for (let i = 0; i < texts.length; i += 10) vectors.push(...await this.request(texts.slice(i, i + 10), true));
    return vectors;
  }
  private async request(texts: string[], batch: boolean): Promise<number[][]> {
    try {
      const s = this.settings;
      const response = await this.fetchImpl(`${embeddingBaseUrl(s).replace(/\/+$/, '')}/embeddings`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.apiKey || 'local-provider'}` },
        body: JSON.stringify({ model: s.model, input: batch ? texts : texts[0], encoding_format: 'float', ...(s.dimensions ? { dimensions: s.dimensions } : {}) }),
      });
      if (!response.ok) { await response.body?.cancel(); throw new Error('Provider request failed'); }
      const reader = response.body?.getReader(); if (!reader) throw new Error('Missing response');
      const chunks: Uint8Array[] = []; let bytes = 0;
      while (true) {
        const part = await reader.read(); if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 16 * 1024 * 1024) { await reader.cancel(); throw new Error('Response too large'); }
        chunks.push(part.value);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString()).data as Array<{ index: number; embedding: number[] }>;
      if (!Array.isArray(data) || data.length !== texts.length) throw new Error('Invalid vector count');
      const sorted = [...data].sort((a, b) => a.index - b.index);
      const dimension = this.dimension ?? sorted[0]?.embedding?.length;
      if (!dimension || dimension > 32768) throw new Error('Invalid dimension');
      const vectors = sorted.map((item, index) => {
        if (item.index !== index || !Array.isArray(item.embedding) || item.embedding.length !== dimension
          || !item.embedding.every(n => typeof n === 'number' && Number.isFinite(n) && Number.isFinite(Math.fround(n)))
          || !item.embedding.some(n => Math.fround(n) !== 0)) throw new Error('Invalid vector');
        return item.embedding;
      });
      this.dimension = dimension;
      this.notify(texts);
      return vectors;
    } catch {
      const error = new MemoryError(502, 'MEMORY_PROVIDER_ERROR', '记忆向量生成失败，请检查模型、密钥及接口配置后重试');
      this.notify(texts, error);
      throw error;
    }
  }
}
