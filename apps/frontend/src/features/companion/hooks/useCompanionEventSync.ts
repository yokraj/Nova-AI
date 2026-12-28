import { useEffect, useRef } from 'react';
import { APP_CONFIG } from '@/config/app.config';
import { ScheduleEventPayload } from '@/features/missions/api/scheduleApi';
import { useCompanionStore } from '../stores/useCompanionStore';

export function useCompanionEventSync(): void {
  const triggerCompanionEvent = useCompanionStore((s) => s.triggerCompanionEvent);
  const activityState = useCompanionStore((s) => s.activityState);
  const activityText = useCompanionStore((s) => s.activityText);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const lastPushedRef = useRef<string>('');

  // Mirror real-time voice/chat/companion state transitions to the floating Electron pet window
  useEffect(() => {
    const push = window.novaDesktop?.pushCompanionState;
    if (!push) return;
    const key = `${activityState}|${activityText}`;
    if (lastPushedRef.current === key) return;
    lastPushedRef.current = key;
    push({ state: activityState, label: activityText });
  }, [activityState, activityText]);

  useEffect(() => {
    let isMounted = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      const token =
        typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
      if (!token) return;

      try {
        ws = new WebSocket(`${APP_CONFIG.wsUrl}?token=${encodeURIComponent(token)}`);
        ws.onopen = () => {
          attempt = 0;
        };
        ws.onmessage = (evt) => {
          if (!isMounted) return;
          try {
            const parsed = JSON.parse(String(evt.data || '{}')) as Partial<ScheduleEventPayload>;
            if (parsed.type !== 'schedule_event' || !parsed.eventId) return;
            if (seenIdsRef.current.has(parsed.eventId)) return;
            seenIdsRef.current.add(parsed.eventId);
            if (seenIdsRef.current.size > 200) {
              const first = seenIdsRef.current.values().next().value;
              if (first) seenIdsRef.current.delete(first);
            }

            const ts = parsed.timestamp ? Date.parse(parsed.timestamp) : Date.now();
            switch (parsed.eventType) {
              case 'schedule.run_started':
                triggerCompanionEvent({
                  source: 'websocket',
                  state: 'working',
                  text: parsed.message || 'Running scheduled task...',
                  timestamp: ts,
                });
                break;
              case 'schedule.approval_required':
                triggerCompanionEvent({
                  source: 'websocket',
                  state: 'approval_required',
                  text: 'Approval required to continue',
                  approvalId: parsed.approvalId || null,
                  timestamp: ts,
                });
                break;
              case 'schedule.auth_required':
                triggerCompanionEvent({
                  source: 'websocket',
                  state: 'head_tilt',
                  text: 'Authentication required in Chrome',
                  timestamp: ts,
                });
                break;
              case 'schedule.run_completed':
                triggerCompanionEvent({
                  source: 'websocket',
                  state: 'celebration',
                  text: 'Scheduled task completed!',
                  timestamp: ts,
                  autoResetMs: 2500,
                });
                break;
              case 'schedule.run_failed':
                triggerCompanionEvent({
                  source: 'websocket',
                  state: 'error',
                  text: parsed.message || 'Scheduled task failed',
                  timestamp: ts,
                  autoResetMs: 4000,
                });
                break;
              case 'schedule.run_cancelled':
                triggerCompanionEvent({
                  source: 'websocket',
                  state: 'idle',
                  text: 'Standing by to help',
                  timestamp: ts,
                });
                break;
            }
          } catch {
            // Ignore non-JSON frames
          }
        };
        ws.onclose = () => {
          if (!isMounted) return;
          const delay = Math.min(20000, 2000 * Math.pow(1.5, attempt));
          attempt += 1;
          reconnectTimer = setTimeout(connect, delay);
        };
        ws.onerror = () => {
          ws?.close();
        };
      } catch {
        // Ignore WS init failure
      }
    };

    connect();
    return () => {
      isMounted = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [triggerCompanionEvent]);
}
