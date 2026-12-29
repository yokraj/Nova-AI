import { useState, useEffect, useCallback, useRef } from 'react';
import { ConversationItem } from '../types/conversation';
import { ConversationMessage } from '../types/message';
import { MOCK_CONVERSATIONS } from '../mock/mockConversationData';
import { conversationApiService } from '../../../services/api/conversationApiService';
import { PersistenceState } from '../../../components/PersistenceStatusIndicator';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PENDING_SELECT_KEY = 'nova:pending-select-conversation';

export function isPersistedConversationId(id: string | null | undefined): id is string {
  return typeof id === 'string' && UUID_RE.test(id);
}

function mapApiMessages(raw: Awaited<ReturnType<typeof conversationApiService.getMessages>>): ConversationMessage[] {
  return raw.map((m) => ({
    id: m.id,
    role: m.role === 'user' || m.role === 'system' ? m.role : 'assistant',
    content: m.content,
    timestamp: m.createdAt
      ? new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : 'Just now',
    status: 'complete',
  }));
}

export function useConversationState() {
  const [conversations, setConversations] = useState<ConversationItem[]>(MOCK_CONVERSATIONS);
  const [activeConversationId, setActiveConversationId] = useState<string | null>('conv-01');
  const [isStreaming, setIsStreaming] = useState(false);
  const [currentThinkingStage, setCurrentThinkingStage] = useState<string | null>(null);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [persistenceState, setPersistenceState] = useState<PersistenceState>('OFFLINE');
  const [historyError, setHistoryError] = useState<string | null>(null);

  const activeConvIdRef = useRef<string | null>('conv-01');
  const loadSeqRef = useRef(0);
  useEffect(() => {
    activeConvIdRef.current = activeConversationId;
  }, [activeConversationId]);

  const notifySidebarUpdated = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('nova:conversations-updated'));
    }
  };

  const loadMessagesForConversation = useCallback(async (convId: string) => {
    if (!isPersistedConversationId(convId)) return;
    const seq = ++loadSeqRef.current;
    try {
      const result = await conversationApiService.getMessagesResult(convId);
      // Drop stale responses if user switched to another conversation while in flight
      if (seq !== loadSeqRef.current || activeConvIdRef.current !== convId) {
        return;
      }
      if (!result.ok) {
        setPersistenceState('OFFLINE');
        setHistoryError(result.error || 'FAILED_TO_LOAD_HISTORY');
        return;
      }
      setHistoryError(null);
      const mappedMsgs = mapApiMessages(result.messages);
      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId ? { ...c, messages: mappedMsgs, messageCount: mappedMsgs.length } : c
        )
      );
      setPersistenceState('PERSISTED');
    } catch {
      if (seq === loadSeqRef.current && activeConvIdRef.current === convId) {
        setPersistenceState('OFFLINE');
        setHistoryError('BACKEND_UNAVAILABLE');
      }
    }
  }, []);

  useEffect(() => {
    let isMounted = true;
    async function loadBackendConversations() {
      setPersistenceState('SYNCING');
      let pendingSelect: string | null = null;
      try {
        pendingSelect = sessionStorage.getItem(PENDING_SELECT_KEY);
        if (pendingSelect) sessionStorage.removeItem(PENDING_SELECT_KEY);
      } catch {
        pendingSelect = null;
      }

      try {
        const remoteConvs = await conversationApiService.listConversations();
        if (!isMounted) return;
        if (remoteConvs && remoteConvs.length > 0) {
          const mapped: ConversationItem[] = remoteConvs.map((rc) => ({
            id: rc.id,
            title: rc.title,
            createdAt: rc.createdAt
              ? new Date(rc.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : 'Just now',
            updatedAt: rc.updatedAt
              ? new Date(rc.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : 'Just now',
            messageCount: 0,
            status: (rc.status as ConversationItem['status']) || 'active',
            messages: [],
          }));
          setConversations(mapped);
          const target =
            pendingSelect && mapped.some((c) => c.id === pendingSelect)
              ? pendingSelect
              : mapped[0].id;
          activeConvIdRef.current = target;
          setActiveConversationId(target);
          setPersistenceState('PERSISTED');
          await loadMessagesForConversation(target);
        } else {
          setPersistenceState('PERSISTED');
        }
      } catch {
        if (isMounted) setPersistenceState('OFFLINE');
      }
    }
    void loadBackendConversations();
    return () => {
      isMounted = false;
    };
  }, [loadMessagesForConversation]);

  const activeConversation =
    conversations.find((c) => c.id === activeConversationId) || conversations[0];

  // Defer backend persistence until the first message is actually sent so clicking
  // "New chat" (even repeatedly) never creates empty database rows.
  const createNewConversation = useCallback((initialTitle?: unknown): string => {
    const title =
      typeof initialTitle === 'string' && initialTitle.trim()
        ? initialTitle.trim().slice(0, 255)
        : 'New Conversation';

    // Reuse an existing empty in-memory draft if one is already active or created
    const existingDraft = conversations.find(
      (c) => !isPersistedConversationId(c.id) && c.messages.length === 0
    );
    if (existingDraft) {
      activeConvIdRef.current = existingDraft.id;
      setActiveConversationId(existingDraft.id);
      setHistoryError(null);
      return existingDraft.id;
    }

    const tempId = `conv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const newConv: ConversationItem = {
      id: tempId,
      title,
      createdAt: 'Just now',
      updatedAt: 'Just now',
      messageCount: 0,
      status: 'active',
      messages: [],
    };
    setConversations((prev) => {
      // Double-check inside functional updater to guard against rapid clicks
      const draft = prev.find(
        (c) => !isPersistedConversationId(c.id) && c.messages.length === 0
      );
      if (draft) {
        activeConvIdRef.current = draft.id;
        setActiveConversationId(draft.id);
        return prev;
      }
      activeConvIdRef.current = tempId;
      setActiveConversationId(tempId);
      return [newConv, ...prev];
    });
    setHistoryError(null);
    return tempId;
  }, [conversations]);

  // Connect Sidebar navigation events (`nova:new-conversation` & `nova:select-conversation`)
  useEffect(() => {
    const onNew = () => {
      createNewConversation('New Conversation');
    };
    const onSelect = (ev: Event) => {
      const detail = (ev as CustomEvent<{ id?: string }>).detail;
      const targetId = detail?.id;
      if (!targetId) return;
      try {
        sessionStorage.removeItem(PENDING_SELECT_KEY);
      } catch {
        // Ignore storage errors
      }
      activeConvIdRef.current = targetId;
      setActiveConversationId(targetId);
      setHistoryError(null);
      void loadMessagesForConversation(targetId);
    };
    window.addEventListener('nova:new-conversation', onNew);
    window.addEventListener('nova:select-conversation', onSelect);
    return () => {
      window.removeEventListener('nova:new-conversation', onNew);
      window.removeEventListener('nova:select-conversation', onSelect);
    };
  }, [createNewConversation, loadMessagesForConversation]);

  const deleteConversation = async (id: string) => {
    setConversations((prev) => {
      const remaining = prev.filter((c) => c.id !== id);
      if (activeConversationId === id) {
        setActiveConversationId(remaining.length > 0 ? remaining[0].id : null);
      }
      return remaining;
    });
    if (isPersistedConversationId(id)) {
      await conversationApiService.deleteConversation(id);
      notifySidebarUpdated();
    }
  };

  const renameConversation = async (id: string, newTitle: string) => {
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, title: newTitle } : c))
    );
    if (isPersistedConversationId(id)) {
      await conversationApiService.renameConversation(id, newTitle);
      notifySidebarUpdated();
    }
  };

  return {
    conversations,
    setConversations,
    activeConversationId,
    setActiveConversationId,
    activeConversation,
    isStreaming,
    setIsStreaming,
    currentThinkingStage,
    setCurrentThinkingStage,
    isHistoryOpen,
    setIsHistoryOpen,
    searchQuery,
    setSearchQuery,
    createNewConversation,
    deleteConversation,
    renameConversation,
    loadMessagesForConversation,
    persistenceState,
    setPersistenceState,
    historyError,
  };
}
