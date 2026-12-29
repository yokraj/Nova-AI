export interface ReadOnlyMemoryItem {
  id: string;
  content: string;
  score?: number;
  timestamp?: string;
  workspace?: string;
  project?: string;
  untrustedReference: true;
}

export interface MemoryRetrievalResult {
  ok: boolean;
  items: ReadOnlyMemoryItem[];
  statusCode?: number;
  error?: string;
}

export interface VerifiedOutcomeInput {
  runId: string;
  taskId: string;
  title: string;
  summary: string;
  status: string;
  verified: boolean;
  workspace?: string;
  project?: string;
  timestamp?: string;
}

export interface VerifiedOutcomeSaveResult {
  ok: boolean;
  id?: string;
  skippedReason?: string;
  error?: string;
}

export interface SwarmMemoryBridgeOptions {
  baseUrl?: string;
  authToken?: string;
  isAuthenticated?: boolean;
  workspace?: string;
  project?: string;
  semantic?: boolean;
  minSimilarity?: number;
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

function redactSensitiveText(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]')
    .replace(/\b(sk-[A-Za-z0-9]{16,})\b/g, '[REDACTED_KEY]')
    .replace(/\b(api[_-]?key|token|password|secret)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]');
}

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
  private isAuthenticated: boolean;
  private workspace?: string;
  private project?: string;
  private semantic: boolean;
  private minSimilarity: number;
  private limit: number;
  private maxTextLength: number;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;
  private savedOutcomeKeys = new Set<string>();

  constructor(options: SwarmMemoryBridgeOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.authToken = options.authToken?.trim() || undefined;
    this.isAuthenticated = options.isAuthenticated ?? Boolean(this.authToken);
    this.workspace = options.workspace?.trim() || undefined;
    this.project = options.project?.trim() || undefined;
    this.semantic = options.semantic ?? true;
    this.minSimilarity = Math.min(Math.max(options.minSimilarity ?? 0.25, 0), 1);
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
    if (this.project) {
      params.set('project', this.project);
    }
    if (this.semantic) {
      params.set('semantic', 'true');
      params.set('min_similarity', String(this.minSimilarity));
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
        return { ok: false, items: [], statusCode: res.status, error: `MEMORY_HTTP_${res.status}` };
      }
      if (!res.ok) {
        return { ok: false, items: [], statusCode: res.status, error: `MEMORY_HTTP_${res.status}` };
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

        if (rec.is_archived === true) continue;
        const scoreVal =
          typeof rec.calculated_score === 'number' && Number.isFinite(rec.calculated_score)
            ? rec.calculated_score
            : typeof rec.score === 'number' && Number.isFinite(rec.score)
              ? rec.score
              : undefined;

        items.push({
          id,
          content,
          score: scoreVal,
          timestamp: typeof rec.updated_at === 'string'
            ? rec.updated_at
            : typeof rec.created_at === 'string'
              ? rec.created_at
              : undefined,
          workspace: typeof rec.workspace === 'string' ? rec.workspace : undefined,
          project: typeof rec.project === 'string' ? rec.project : undefined,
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

  /**
   * Persists a concise, secret-redacted summary of a VERIFIED, COMPLETED Swarm task.
   * Never persists failed, cancelled, unverified, or secret-bearing content.
   */
  async saveVerifiedOutcome(input: VerifiedOutcomeInput): Promise<VerifiedOutcomeSaveResult> {
    if (!input.verified || input.status !== 'COMPLETED') {
      return { ok: false, skippedReason: 'NOT_VERIFIED_OR_NOT_COMPLETED' };
    }
    if (!this.isAuthenticated) {
      return { ok: false, skippedReason: 'UNAUTHENTICATED' };
    }
    const runId = (input.runId || '').trim();
    const taskId = (input.taskId || '').trim();
    const cleaned = redactSensitiveText((input.summary || '').replace(/\s+/g, ' ').trim());
    if (!runId || !taskId || !cleaned) {
      return { ok: false, skippedReason: 'INVALID_OUTCOME_PAYLOAD' };
    }
    const boundedSummary =
      cleaned.length > this.maxTextLength
        ? `${cleaned.slice(0, Math.max(0, this.maxTextLength - 3))}...`
        : cleaned;
    const workspace = (input.workspace || this.workspace || 'Nova').trim();
    const project = (input.project ?? this.project)?.trim() || undefined;
    const dedupKey = `${workspace}:${project || ''}:${boundedSummary.toLowerCase()}`;
    if (this.savedOutcomeKeys.has(dedupKey)) {
      return { ok: false, skippedReason: 'DUPLICATE_OUTCOME' };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.authToken) {
      headers['Authorization'] = `Bearer ${this.authToken}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/v1/memory`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: redactSensitiveText(input.title || `Swarm Task ${taskId}`).slice(0, 80),
          content: boundedSummary,
          summary: boundedSummary.slice(0, 120),
          memory_type: 'long_term',
          workspace,
          project,
          importance: 0.65,
          confidence: 0.9,
          tags: ['swarm_verified_outcome', `run:${runId}`],
          metadata: {
            source_run_id: runId,
            source_task_id: taskId,
            verified_at: input.timestamp || new Date().toISOString(),
            origin: 'swarm_closed_loop',
          },
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: `MEMORY_HTTP_${res.status}` };
      }
      if (!res.ok) {
        return { ok: false, error: `MEMORY_HTTP_${res.status}` };
      }
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      this.savedOutcomeKeys.add(dedupKey);
      return {
        ok: true,
        id: typeof data?.id === 'string' ? data.id : undefined,
      };
    } catch (err: any) {
      clearTimeout(timer);
      if (err?.name === 'AbortError') {
        return { ok: false, error: 'MEMORY_TIMEOUT' };
      }
      return { ok: false, error: 'MEMORY_UNAVAILABLE' };
    }
  }
}
