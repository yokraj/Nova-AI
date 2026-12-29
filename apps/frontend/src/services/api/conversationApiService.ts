import { apiClient } from '../../lib/axios';

export interface ConversationApiItem {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageApiItem {
  id: string;
  conversationId: string;
  role: string;
  content: string;
  tokenCount: number;
  createdAt: string;
}

function mapConvItem(raw: Record<string, unknown>): ConversationApiItem | null {
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!id) return null;
  return {
    id,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'New chat',
    status: typeof raw.status === 'string' ? raw.status : 'ACTIVE',
    createdAt: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
    updatedAt: String(raw.updated_at ?? raw.updatedAt ?? raw.last_message_at ?? raw.created_at ?? new Date().toISOString()),
  };
}

function mapMessageItem(raw: Record<string, unknown>): MessageApiItem | null {
  const id = typeof raw.id === 'string' ? raw.id : '';
  const content = typeof raw.content === 'string' ? raw.content : '';
  if (!id) return null;
  return {
    id,
    conversationId: String(raw.conversation_id ?? raw.conversationId ?? ''),
    role: typeof raw.role === 'string' ? raw.role : 'assistant',
    content,
    tokenCount: typeof raw.token_count === 'number' ? raw.token_count : 0,
    createdAt: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
  };
}

function hasDesktopConvIpc(): boolean {
  return typeof window !== 'undefined' && typeof window.novaDesktop?.listConversations === 'function';
}

export interface ConversationSearchApiItem {
  id: string;
  title: string;
  status: string;
  matchedIn: 'title' | 'message';
  snippet: string;
  createdAt: string;
  updatedAt: string;
}

function mapSearchItem(raw: Record<string, unknown>): ConversationSearchApiItem | null {
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!id) return null;
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'New chat';
  return {
    id,
    title,
    status: typeof raw.status === 'string' ? raw.status : 'ACTIVE',
    matchedIn: raw.matched_in === 'title' ? 'title' : 'message',
    snippet: typeof raw.snippet === 'string' && raw.snippet.trim() ? raw.snippet : title,
    createdAt: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
    updatedAt: String(raw.updated_at ?? raw.updatedAt ?? raw.created_at ?? new Date().toISOString()),
  };
}

export class ConversationApiService {
  async listConversations(limit = 50, offset = 0): Promise<ConversationApiItem[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const safeOffset = Math.max(0, Math.floor(offset));
    try {
      if (hasDesktopConvIpc()) {
        const res = await window.novaDesktop!.listConversations!({
          limit: safeLimit,
          offset: safeOffset,
        });
        if (!res.ok || !Array.isArray(res.data)) return [];
        return res.data.map(mapConvItem).filter((x): x is ConversationApiItem => x !== null);
      }
      const res = await apiClient.get(`/conversations?limit=${safeLimit}&offset=${safeOffset}`);
      if (!Array.isArray(res.data)) return [];
      return res.data.map(mapConvItem).filter((x): x is ConversationApiItem => x !== null);
    } catch {
      return [];
    }
  }

  async searchConversations(query: string, limit = 20): Promise<ConversationSearchApiItem[]> {
    const clean = (query || '').trim().slice(0, 200);
    if (!clean) return [];
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    try {
      if (typeof window !== 'undefined' && typeof window.novaDesktop?.searchConversations === 'function') {
        const res = await window.novaDesktop.searchConversations(clean, safeLimit);
        if (!res.ok || !Array.isArray(res.data)) return [];
        return res.data.map(mapSearchItem).filter((x): x is ConversationSearchApiItem => x !== null);
      }
      const res = await apiClient.get(
        `/conversations/search?q=${encodeURIComponent(clean)}&limit=${safeLimit}`
      );
      if (!Array.isArray(res.data)) return [];
      return res.data.map(mapSearchItem).filter((x): x is ConversationSearchApiItem => x !== null);
    } catch {
      return [];
    }
  }

  async createConversation(title: string): Promise<ConversationApiItem | null> {
    const cleanTitle = (title || 'New Conversation').trim().slice(0, 255);
    try {
      if (typeof window !== 'undefined' && typeof window.novaDesktop?.createConversation === 'function') {
        const res = await window.novaDesktop.createConversation(cleanTitle);
        if (!res.ok || !res.data) return null;
        return mapConvItem(res.data);
      }
      const res = await apiClient.post('/conversations', { title: cleanTitle });
      return res.data ? mapConvItem(res.data) : null;
    } catch {
      return null;
    }
  }

  async getMessagesResult(
    conversationId: string
  ): Promise<{ ok: boolean; messages: MessageApiItem[]; status?: number; error?: string }> {
    if (!conversationId) return { ok: false, messages: [], error: 'INVALID_CONVERSATION_ID' };
    try {
      if (typeof window !== 'undefined' && typeof window.novaDesktop?.getConversationMessages === 'function') {
        const res = await window.novaDesktop.getConversationMessages(conversationId);
        if (!res.ok || !Array.isArray(res.data)) {
          return { ok: false, messages: [], status: res.status, error: res.error || 'LOAD_FAILED' };
        }
        return {
          ok: true,
          status: res.status,
          messages: res.data.map(mapMessageItem).filter((x): x is MessageApiItem => x !== null),
        };
      }
      const res = await apiClient.get(`/conversations/${encodeURIComponent(conversationId)}/messages`);
      if (!Array.isArray(res.data)) {
        return { ok: false, messages: [], error: 'MALFORMED_RESPONSE' };
      }
      return {
        ok: true,
        status: res.status,
        messages: res.data.map(mapMessageItem).filter((x): x is MessageApiItem => x !== null),
      };
    } catch {
      return { ok: false, messages: [], error: 'BACKEND_UNAVAILABLE' };
    }
  }

  async getMessages(conversationId: string): Promise<MessageApiItem[]> {
    const out = await this.getMessagesResult(conversationId);
    return out.ok ? out.messages : [];
  }

  async getConversation(id: string): Promise<ConversationApiItem | null> {
    try {
      const res = await apiClient.get(`/conversations/${id}`);
      return res.data ? mapConvItem(res.data) : null;
    } catch {
      return null;
    }
  }

  async addMessage(conversationId: string, role: string, content: string): Promise<MessageApiItem | null> {
    if (!conversationId || !content.trim()) return null;
    try {
      if (typeof window !== 'undefined' && typeof window.novaDesktop?.addConversationMessage === 'function') {
        const res = await window.novaDesktop.addConversationMessage(conversationId, role, content);
        if (!res.ok || !res.data) return null;
        return mapMessageItem(res.data);
      }
      const res = await apiClient.post(`/conversations/${encodeURIComponent(conversationId)}/messages`, {
        role,
        content,
      });
      return res.data ? mapMessageItem(res.data) : null;
    } catch {
      return null;
    }
  }

  async renameConversation(id: string, title: string): Promise<boolean> {
    const cleanTitle = (title || '').trim().slice(0, 255);
    if (!id || !cleanTitle) return false;
    try {
      if (typeof window !== 'undefined' && typeof window.novaDesktop?.renameConversation === 'function') {
        const res = await window.novaDesktop.renameConversation(id, cleanTitle);
        return Boolean(res.ok);
      }
      await apiClient.patch(`/conversations/${encodeURIComponent(id)}`, { title: cleanTitle });
      return true;
    } catch {
      return false;
    }
  }

  async deleteConversation(id: string): Promise<boolean> {
    if (!id) return false;
    try {
      if (typeof window !== 'undefined' && typeof window.novaDesktop?.deleteConversation === 'function') {
        const res = await window.novaDesktop.deleteConversation(id);
        return Boolean(res.ok);
      }
      await apiClient.delete(`/conversations/${encodeURIComponent(id)}`);
      return true;
    } catch {
      return false;
    }
  }
}

export const conversationApiService = new ConversationApiService();
