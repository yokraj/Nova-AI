export interface ReadOnlyMemoryItem {
  id: string;
  content: string;
  score?: number;
  timestamp?: string;
  workspace?: string;
  untrustedReference: true;
}

export interface MemoryRetrievalResult {
  ok: boolean;
  items: ReadOnlyMemoryItem[];
  error?: string;
}

export interface SwarmMemoryBridgeOptions {
  baseUrl?: string;
  authToken?: string;
  workspace?: string;
  limit?: number;
  maxTextLength?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

const DEFAULT_BASE_URL = 'http://127.0.0.1:8000';
const MAX_QUERY_LENGTH = 256;
const MAX_RESULTS_CAP = 5;
const MAX_TEXT_LENGTH_CAP = 300;
const DEFAULT_TIMEOUT_MS = 2000;

/**
 * Strictly read-only, authenticated client for Nova's existing FastAPI endpoint:
 *   GET /api/v1/memory/search
 *
 * Security invariants:
 * - Read-only GET only (never creates, updates, or deletes memory).
 * - Never exposes credentials to the renderer or LLM prompts.
 * - Every returned snippet is tagged untrustedReference: true.
 * - Fails closed on unauthorized (401/403), malformed, or oversized responses.
 * - Optional: Swarm runs normally if the backend is offline or times out.
 */
export class SwarmMemoryBridge {
  private baseUrl: string;
  private authToken?: string;
  private workspace?: string;
  private limit: number;
  private maxTextLength: number;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(options: SwarmMemoryBridgeOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.authToken = options.authToken?.trim() || undefined;
    this.workspace = options.workspace?.trim() || undefined;
    this.limit = Math.min(Math.max(Math.floor(options.limit ?? MAX_RESULTS_CAP), 1), MAX_RESULTS_CAP);
    this.maxTextLength = Math.min(
      Math.max(Math.floor(options.maxTextLength ?? MAX_TEXT_LENGTH_CAP), 16),
      MAX_TEXT_LENGTH_CAP
    );
    this.timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 100), 10_000);
    this.fetchImpl = options.fetchFn ?? fetch;
  }

  async searchReadOnly(query: string, signal?: AbortSignal): Promise<MemoryRetrievalResult> {
    if (typeof query !== 'string') {
      return { ok: false, items: [], error: 'INVALID_MEMORY_QUERY' };
    }
    const boundedQuery = query.trim().slice(0, MAX_QUERY_LENGTH);
    if (!boundedQuery) {
      return { ok: false, items: [], error: 'INVALID_MEMORY_QUERY' };
    }
    if (signal?.aborted) {
      return { ok: false, items: [], error: 'MEMORY_CANCELLED' };
    }

    const params = new URLSearchParams({
      query: boundedQuery,
      limit: String(this.limit),
    });
    if (this.workspace) {
      params.set('workspace', this.workspace);
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.authToken) {
      headers['Authorization'] = `Bearer ${this.authToken}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/v1/memory/search?${params.toString()}`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);

      if (res.status === 401 || res.status === 403) {
        return { ok: false, items: [], error: 'MEMORY_UNAUTHORIZED' };
      }
      if (!res.ok) {
        return { ok: false, items: [], error: `MEMORY_HTTP_${res.status}` };
      }

      let raw: unknown;
      try {
        raw = await res.json();
      } catch {
        return { ok: false, items: [], error: 'MALFORMED_MEMORY_RESPONSE' };
      }

      if (!Array.isArray(raw)) {
        return { ok: false, items: [], error: 'MALFORMED_MEMORY_RESPONSE' };
      }

      const items: ReadOnlyMemoryItem[] = [];
      for (const entry of raw) {
        if (items.length >= this.limit) break;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : '';
        const textSource =
          typeof rec.content === 'string'
            ? rec.content
            : typeof rec.summary === 'string'
              ? rec.summary
              : '';
        if (!id || !textSource.trim()) continue;
        const content =
          textSource.length > this.maxTextLength
            ? `${textSource.slice(0, Math.max(0, this.maxTextLength - 3))}...`
            : textSource;

        items.push({
          id,
          content,
          score: typeof rec.score === 'number' && Number.isFinite(rec.score) ? rec.score : undefined,
          timestamp: typeof rec.updated_at === 'string'
            ? rec.updated_at
            : typeof rec.created_at === 'string'
              ? rec.created_at
              : undefined,
          workspace: typeof rec.workspace === 'string' ? rec.workspace : undefined,
          untrustedReference: true,
        });
      }

      return { ok: true, items };
    } catch (err: any) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
        return { ok: false, items: [], error: 'MEMORY_CANCELLED' };
      }
      if (err?.name === 'AbortError') {
        return { ok: false, items: [], error: 'MEMORY_TIMEOUT' };
      }
      return { ok: false, items: [], error: 'MEMORY_UNAVAILABLE' };
    }
  }
}
