import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Loader2,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  formatKnowledgeError,
  knowledgeDocumentService,
  KnowledgeDocumentRecord,
  KnowledgeSearchHit,
} from '../../../services/api/knowledgeDocumentService';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export const KnowledgeDocumentsPanel: React.FC = () => {
  const [documents, setDocuments] = useState<KnowledgeDocumentRecord[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<KnowledgeSearchHit[] | null>(null);
  const [searchMode, setSearchMode] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshDocuments = useCallback(async () => {
    if (!knowledgeDocumentService.isAvailable()) return;
    setLoadingDocs(true);
    try {
      const res = await knowledgeDocumentService.listDocuments();
      if (res.ok && res.data) {
        setDocuments(res.data);
      } else if (res.error === 'UNAUTHENTICATED') {
        setFeedback({ kind: 'info', text: formatKnowledgeError(res.error, res.message) });
      }
    } finally {
      setLoadingDocs(false);
    }
  }, []);

  useEffect(() => {
    void refreshDocuments();
  }, [refreshDocuments]);

  const handleFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const lower = file.name.toLowerCase();
    const isText = lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.markdown');
    const isBinary = lower.endsWith('.docx') || lower.endsWith('.pdf');
    if (!isText && !isBinary) {
      setFeedback({
        kind: 'error',
        text: 'Unsupported file format. Please choose a TXT, Markdown (.md), or DOCX file.',
      });
      return;
    }

    setUploading(true);
    setFeedback({ kind: 'info', text: `Indexing "${file.name}" locally...` });
    try {
      const payload = isText
        ? { filename: file.name, title: file.name, content_text: await file.text(), workspace: 'Nova' }
        : {
            filename: file.name,
            title: file.name,
            content_base64: arrayBufferToBase64(await file.arrayBuffer()),
            workspace: 'Nova',
          };

      const res = await knowledgeDocumentService.ingestDocument(payload);
      if (!res.ok || !res.data) {
        setFeedback({ kind: 'error', text: formatKnowledgeError(res.error, res.message) });
        return;
      }

      const { status, chunks_indexed, document } = res.data;
      if (status === 'unchanged') {
        setFeedback({
          kind: 'info',
          text: `"${document.title}" is unchanged — skipped re-embedding (${document.chunk_count} chunks already indexed).`,
        });
      } else if (status === 'reindexed') {
        setFeedback({
          kind: 'success',
          text: `Reindexed "${document.title}" — ${chunks_indexed} chunk${chunks_indexed === 1 ? '' : 's'} updated.`,
        });
      } else {
        setFeedback({
          kind: 'success',
          text: `Indexed "${document.title}" — ${chunks_indexed} chunk${chunks_indexed === 1 ? '' : 's'} saved locally.`,
        });
      }
      await refreshDocuments();
    } catch {
      setFeedback({ kind: 'error', text: 'Failed to read or index the selected file.' });
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (docId: string) => {
    setDeletingId(docId);
    setFeedback(null);
    try {
      const res = await knowledgeDocumentService.deleteDocument(docId);
      if (!res.ok) {
        setFeedback({ kind: 'error', text: formatKnowledgeError(res.error, res.message) });
        return;
      }
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      setSearchResults((prev) => (prev ? prev.filter((h) => h.document_id !== docId) : null));
      setFeedback({ kind: 'success', text: 'Document and its indexed chunks/vectors were removed.' });
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await knowledgeDocumentService.searchDocuments(trimmed, 'Nova', 5);
      if (!res.ok || !res.data) {
        setSearchResults(null);
        setSearchError(formatKnowledgeError(res.error, res.message));
        return;
      }
      setSearchMode(res.data.mode);
      setSearchResults(res.data.results);
    } finally {
      setSearching(false);
    }
  };

  return (
    <section className="p-5 rounded-3xl bg-slate-900/90 border border-slate-800 space-y-5 shadow-xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-2xl bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-100">Knowledge Documents</h2>
            <p className="text-xs text-slate-400">
              Private, local document store (TXT, Markdown, DOCX) • Separate from personal memory
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.md,.markdown,.docx,.pdf"
            onChange={handleFileSelected}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-300 text-xs font-medium transition disabled:opacity-50"
          >
            {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
            {uploading ? 'Indexing...' : 'Upload Document'}
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs ${
            feedback.kind === 'error'
              ? 'bg-red-950/40 border-red-500/30 text-red-200'
              : feedback.kind === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-200'
              : 'bg-slate-950/60 border-slate-700 text-slate-300'
          }`}
        >
          {feedback.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
          ) : feedback.kind === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
          ) : (
            <FileText className="w-4 h-4 shrink-0 mt-0.5 text-cyan-400" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Hybrid Document Search */}
      <form onSubmit={handleSearch} className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search your indexed documents..."
            className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 pl-9 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500/50"
          />
        </div>
        <button
          type="submit"
          disabled={searching || !query.trim()}
          className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 font-medium transition disabled:opacity-50"
        >
          {searching ? 'Searching...' : 'Search'}
        </button>
      </form>

      {searchError && (
        <div className="p-3 rounded-xl bg-red-950/40 border border-red-500/30 text-xs text-red-200">
          {searchError}
        </div>
      )}

      {searchResults !== null && (
        <div className="space-y-2">
          <div className="text-[11px] font-mono text-slate-400 uppercase tracking-wider">
            Document Passages ({searchResults.length})
            {searchMode ? ` • ${searchMode}` : ''}
          </div>
          {searchResults.length === 0 ? (
            <div className="p-3 rounded-xl bg-slate-950/50 border border-slate-800 text-xs text-slate-400">
              No matching document passages found above the relevance threshold.
            </div>
          ) : (
            <div className="space-y-2">
              {searchResults.map((hit) => (
                <div
                  key={hit.chunk_id}
                  className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-cyan-300">
                      {hit.title}
                      {hit.section ? ` › ${hit.section}` : ''}
                    </span>
                    <span className="font-mono text-slate-500">
                      chunk #{hit.chunk_index} • score {hit.rerank_score.toFixed(3)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap">
                    {hit.snippet}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Indexed Documents List */}
      <div className="space-y-2">
        <div className="text-[11px] font-mono text-slate-400 uppercase tracking-wider">
          Indexed Documents ({documents.length})
        </div>
        {loadingDocs ? (
          <div className="flex items-center gap-2 text-xs text-slate-400 py-3">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Loading your documents...
          </div>
        ) : documents.length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-950/50 border border-slate-800 text-xs text-slate-400">
            No documents indexed yet. Upload a TXT, Markdown (.md), or DOCX file to get started.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-950/40">
            {documents.map((doc) => (
              <div key={doc.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-medium text-slate-100 truncate">{doc.title}</span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono uppercase text-cyan-300">
                      {doc.file_type}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/20 text-[10px] font-mono text-emerald-300">
                      {doc.status}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono">
                    {doc.chunk_count} chunk{doc.chunk_count === 1 ? '' : 's'} • {doc.char_count} chars
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {confirmDeleteId === doc.id ? (
                    <>
                      <button
                        type="button"
                        disabled={deletingId === doc.id}
                        onClick={() => handleDelete(doc.id)}
                        className="px-2.5 py-1 rounded-lg bg-red-600/80 hover:bg-red-600 text-[11px] text-white font-medium transition disabled:opacity-50"
                      >
                        {deletingId === doc.id ? 'Deleting...' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 transition"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(doc.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800/70 hover:bg-red-950/60 border border-slate-700 hover:border-red-500/30 text-[11px] text-slate-300 hover:text-red-300 transition"
                    >
                      <Trash2 className="w-3 h-3" />
                      Delete
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};

export default KnowledgeDocumentsPanel;
