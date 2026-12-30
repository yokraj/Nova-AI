/**
 * Authenticated Knowledge Document Service (V1.6.8.1).
 *
 * Uses Electron main-process IPC backed by BackendAuthManager so JWTs are never
 * exposed to the renderer and owner identity is always derived server-side.
 */

export interface KnowledgeDocumentRecord {
  id: string;
  source_kind: string;
  source_key: string;
  title: string;
  file_type: string;
  workspace: string;
  project?: string | null;
  content_hash: string;
  char_count: number;
  chunk_count: number;
  embedding_model: string;
  embedding_dimension: number;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeSearchHit {
  source_kind: string;
  document_id: string;
  title: string;
  file_type: string;
  chunk_id: string;
  chunk_index: number;
  section?: string | null;
  char_start: number;
  char_end: number;
  snippet: string;
  semantic_score: number;
  keyword_score: number;
  rrf_score: number;
  rerank_score: number;
}

export interface KnowledgeServiceResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
  message?: string;
  status?: number;
}

function getBridge() {
  return typeof window !== 'undefined' ? window.novaDesktop : undefined;
}

export function formatKnowledgeError(error?: string, message?: string): string {
  if (error === 'PDF_PARSER_UNAVAILABLE') {
    return 'PDF text extraction is not yet available in this local environment because pypdf is not installed. Please upload TXT, Markdown (.md), or DOCX files.';
  }
  if (error === 'UNAUTHENTICATED') {
    return 'Please sign in to manage your personal knowledge documents.';
  }
  if (error === 'UNSUPPORTED_FORMAT') {
    return message || 'Unsupported file format. Upload TXT, Markdown (.md), or DOCX files.';
  }
  if (error === 'MALFORMED_DOCX') {
    return message || 'The DOCX file appears to be invalid or corrupted.';
  }
  if (error === 'EMPTY_DOCUMENT' || error === 'NO_EXTRACTABLE_TEXT') {
    return 'No extractable text was found in this document.';
  }
  if (error === 'EMBEDDING_FAILED') {
    return 'Local embedding generation failed. Ensure Ollama and nomic-embed-text are running.';
  }
  if (error === 'BACKEND_UNAVAILABLE') {
    return 'Unable to reach Nova backend. Verify the local backend service is running.';
  }
  return message || error || 'Operation failed.';
}

export const knowledgeDocumentService = {
  isAvailable(): boolean {
    return typeof getBridge()?.listKnowledgeDocuments === 'function';
  },

  async listDocuments(workspace?: string): Promise<KnowledgeServiceResult<KnowledgeDocumentRecord[]>> {
    const bridge = getBridge();
    if (!bridge?.listKnowledgeDocuments) {
      return { ok: false, error: 'IPC_UNAVAILABLE', message: 'Desktop bridge unavailable.' };
    }
    const res = await bridge.listKnowledgeDocuments({ workspace, limit: 100 });
    if (!res.ok) return { ok: false, error: res.error, message: res.message, status: res.status };
    const docs = Array.isArray(res.data?.documents)
      ? (res.data.documents as KnowledgeDocumentRecord[])
      : [];
    return { ok: true, data: docs, status: res.status };
  },

  async ingestDocument(payload: {
    filename: string;
    title?: string;
    content_text?: string;
    content_base64?: string;
    workspace?: string;
  }): Promise<KnowledgeServiceResult<{ status: string; chunks_indexed: number; document: KnowledgeDocumentRecord }>> {
    const bridge = getBridge();
    if (!bridge?.ingestKnowledgeDocument) {
      return { ok: false, error: 'IPC_UNAVAILABLE', message: 'Desktop bridge unavailable.' };
    }
    const res = await bridge.ingestKnowledgeDocument(payload);
    if (!res.ok) return { ok: false, error: res.error, message: res.message, status: res.status };
    return {
      ok: true,
      status: res.status,
      data: res.data as { status: string; chunks_indexed: number; document: KnowledgeDocumentRecord },
    };
  },

  async deleteDocument(docId: string): Promise<KnowledgeServiceResult<boolean>> {
    const bridge = getBridge();
    if (!bridge?.deleteKnowledgeDocument) {
      return { ok: false, error: 'IPC_UNAVAILABLE', message: 'Desktop bridge unavailable.' };
    }
    const res = await bridge.deleteKnowledgeDocument(docId);
    if (!res.ok) return { ok: false, error: res.error, message: res.message, status: res.status };
    return { ok: true, data: true, status: res.status };
  },

  async searchDocuments(
    query: string,
    workspace = 'Nova',
    limit = 5
  ): Promise<KnowledgeServiceResult<{ mode: string; results: KnowledgeSearchHit[] }>> {
    const bridge = getBridge();
    if (!bridge?.searchKnowledgeDocuments) {
      return { ok: false, error: 'IPC_UNAVAILABLE', message: 'Desktop bridge unavailable.' };
    }
    const res = await bridge.searchKnowledgeDocuments({ query, workspace, limit });
    if (!res.ok) return { ok: false, error: res.error, message: res.message, status: res.status };
    const results = Array.isArray(res.data?.results)
      ? (res.data.results as KnowledgeSearchHit[])
      : [];
    const mode = typeof res.data?.mode === 'string' ? res.data.mode : 'hybrid_knowledge';
    return { ok: true, data: { mode, results }, status: res.status };
  },
};
