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
  const conversationsRef = useRef<ConversationItem[]>(MOCK_CONVERSATIONS);
  const userNavigatedRef = useRef(false);
  const loadSeqRef = useRef(0);
  useEffect(() => {
    activeConvIdRef.current = activeConversationId;
  }, [activeConversationId]);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  const setActiveConversationIdSync = useCallback(
    (next: string | null | ((prev: string | null) => string | null)) => {
      if (typeof next === 'function') {
        const computed = next(activeConvIdRef.current);
        activeConvIdRef.current = computed;
        setActiveConversationId(computed);
      } else {
        activeConvIdRef.current = next;
        setActiveConversationId(next);
      }
    },
    []
  );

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
      const updated = conversationsRef.current.map((c) =>
        c.id === convId ? { ...c, messages: mappedMsgs, messageCount: mappedMsgs.length } : c
      );
      conversationsRef.current = updated;
      setConversations(updated);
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
          // Preserve any local drafts or in-flight conversations created while initial load ran
          const remoteIds = new Set(mapped.map((c) => c.id));
          const localDraftsOrNew = conversationsRef.current.filter(
            (c) =>
              !remoteIds.has(c.id) &&
              (!isPersistedConversationId(c.id) || c.messages.length > 0) &&
              !c.id.startsWith('conv-0')
          );
          const merged =
            localDraftsOrNew.length > 0 ? [...localDraftsOrNew, ...mapped] : mapped;
          conversationsRef.current = merged;
          setConversations(merged);

          const curActive = activeConvIdRef.current;
          const hasDraftOrUserNav =
            userNavigatedRef.current ||
            (typeof curActive === 'string' &&
              !curActive.startsWith('conv-0') &&
              !isPersistedConversationId(curActive));

          if (hasDraftOrUserNav) {
            setPersistenceState('PERSISTED');
            return;
          }

          const target =
            pendingSelect && merged.some((c) => c.id === pendingSelect)
              ? pendingSelect
              : merged[0].id;
          setActiveConversationIdSync(target);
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
  // Never mutate refs or call setState inside a React functional updater.
  const createNewConversation = useCallback((initialTitle?: unknown): string => {
    userNavigatedRef.current = true;
    const title =
      typeof initialTitle === 'string' && initialTitle.trim()
        ? initialTitle.trim().slice(0, 255)
        : 'New Conversation';

    // Reuse an existing empty in-memory draft if one is already created
    const existingDraft = conversationsRef.current.find(
      (c) => !isPersistedConversationId(c.id) && c.messages.length === 0
    );
    if (existingDraft) {
      setActiveConversationIdSync(existingDraft.id);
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
    const nextList = [newConv, ...conversationsRef.current];
    conversationsRef.current = nextList;
    setActiveConversationIdSync(tempId);
    setConversations(nextList);
    setHistoryError(null);
    return tempId;
  }, [setActiveConversationIdSync]);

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
      userNavigatedRef.current = true;
      setActiveConversationIdSync(targetId);
      setHistoryError(null);
      void loadMessagesForConversation(targetId);
    };
    window.addEventListener('nova:new-conversation', onNew);
    window.addEventListener('nova:select-conversation', onSelect);
    return () => {
      window.removeEventListener('nova:new-conversation', onNew);
      window.removeEventListener('nova:select-conversation', onSelect);
    };
  }, [createNewConversation, loadMessagesForConversation, setActiveConversationIdSync]);

  const deleteConversation = async (id: string) => {
    const remaining = conversationsRef.current.filter((c) => c.id !== id);
    conversationsRef.current = remaining;
    setConversations(remaining);
    if (activeConvIdRef.current === id) {
      setActiveConversationIdSync(remaining.length > 0 ? remaining[0].id : null);
    }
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
    conversationsRef,
    setConversations,
    activeConversationId,
    activeConvIdRef,
    setActiveConversationId: setActiveConversationIdSync,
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
