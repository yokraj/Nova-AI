import { APP_CONFIG } from '@/config/app.config';

export type ScheduleType = 'ONCE' | 'DAILY' | 'WEEKLY' | 'INTERVAL' | 'CRON';
export type ScheduleStatus = 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'CANCELLED';
export type MissedRunPolicy = 'SKIP' | 'RUN_ONCE_CATCHUP' | 'FAIL';
export type OverlapPolicy = 'SKIP_IF_RUNNING' | 'QUEUE' | 'ALLOW';
export type ScheduledRunStatus =
  | 'PENDING'
  | 'CLAIMED'
  | 'RUNNING'
  | 'AWAITING_APPROVAL'
  | 'AWAITING_AUTH'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'SKIPPED';

export interface ScheduleItem {
  id: string;
  name: string;
  goal: string;
  scheduleType: ScheduleType;
  scheduleExpr: string | null;
  timezone: string;
  status: ScheduleStatus;
  missedRunPolicy: MissedRunPolicy;
  overlapPolicy: OverlapPolicy;
  maxRetries: number;
  nextRunAtUtc: string | null;
  lastRunAtUtc: string | null;
  activeRunId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledRunItem {
  id: string;
  scheduleId: string;
  idempotencyKey: string;
  scheduledForUtc: string;
  status: ScheduledRunStatus;
  claimedBy: string | null;
  claimedAtUtc: string | null;
  agentPlanId: string | null;
  workflowId: string | null;
  approvalId: string | null;
  attempt: number;
  errorSummary: string | null;
  startedAtUtc: string | null;
  finishedAtUtc: string | null;
  createdAt: string;
}

export interface ScheduleEventPayload {
  type: 'schedule_event';
  channel: 'schedules';
  eventId: string;
  eventType: string;
  scheduleId: string;
  runId?: string | null;
  workflowId?: string | null;
  agentPlanId?: string | null;
  approvalId?: string | null;
  status?: string | null;
  message?: string | null;
  timestamp: string;
}

export interface CreateSchedulePayload {
  name: string;
  goal: string;
  scheduleType: ScheduleType;
  scheduleExpr?: string | null;
  timezone: string;
  missedRunPolicy?: MissedRunPolicy;
  overlapPolicy?: OverlapPolicy;
  maxRetries?: number;
}

export interface UpdateSchedulePayload {
  name?: string;
  goal?: string;
  scheduleType?: ScheduleType;
  scheduleExpr?: string | null;
  timezone?: string;
  missedRunPolicy?: MissedRunPolicy;
  overlapPolicy?: OverlapPolicy;
  maxRetries?: number;
}

function getAuthHeaders(): HeadersInit {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
  if (!token) {
    throw new Error('Authentication required: sign in to manage schedules.');
  }
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

async function handleJsonResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const errBody = (await res.json()) as { detail?: string; message?: string };
      detail = errBody.detail || errBody.message || detail;
    } catch {
      // Keep statusText
    }
    throw new Error(`HTTP ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

const BASE = `${APP_CONFIG.apiBaseUrl}/schedules`;

export const scheduleApi = {
  async list(): Promise<ScheduleItem[]> {
    const res = await fetch(BASE, { method: 'GET', headers: getAuthHeaders() });
    return handleJsonResponse<ScheduleItem[]>(res);
  },

  async get(scheduleId: string): Promise<ScheduleItem> {
    const res = await fetch(`${BASE}/${encodeURIComponent(scheduleId)}`, {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    return handleJsonResponse<ScheduleItem>(res);
  },

  async create(payload: CreateSchedulePayload): Promise<ScheduleItem> {
    const res = await fetch(BASE, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    });
    return handleJsonResponse<ScheduleItem>(res);
  },

  async update(scheduleId: string, payload: UpdateSchedulePayload): Promise<ScheduleItem> {
    const res = await fetch(`${BASE}/${encodeURIComponent(scheduleId)}`, {
      method: 'PATCH',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    });
    return handleJsonResponse<ScheduleItem>(res);
  },

  async pause(scheduleId: string): Promise<ScheduleItem> {
    const res = await fetch(`${BASE}/${encodeURIComponent(scheduleId)}/pause`, {
      method: 'POST',
      headers: getAuthHeaders(),
    });
    return handleJsonResponse<ScheduleItem>(res);
  },

  async resume(scheduleId: string): Promise<ScheduleItem> {
    const res = await fetch(`${BASE}/${encodeURIComponent(scheduleId)}/resume`, {
      method: 'POST',
      headers: getAuthHeaders(),
    });
    return handleJsonResponse<ScheduleItem>(res);
  },

  async cancel(scheduleId: string): Promise<ScheduleItem> {
    const res = await fetch(`${BASE}/${encodeURIComponent(scheduleId)}/cancel`, {
      method: 'POST',
      headers: getAuthHeaders(),
    });
    return handleJsonResponse<ScheduleItem>(res);
  },

  async listRuns(scheduleId: string): Promise<ScheduledRunItem[]> {
    const res = await fetch(`${BASE}/${encodeURIComponent(scheduleId)}/runs`, {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    return handleJsonResponse<ScheduledRunItem[]>(res);
  },

  async resumeRun(scheduleId: string, runId: string, approvalToken?: string): Promise<ScheduledRunItem> {
    const res = await fetch(
      `${BASE}/${encodeURIComponent(scheduleId)}/runs/${encodeURIComponent(runId)}/resume`,
      {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(approvalToken ? { approvalToken } : {}),
      }
    );
    return handleJsonResponse<ScheduledRunItem>(res);
  },

  async cancelRun(scheduleId: string, runId: string): Promise<ScheduledRunItem> {
    const res = await fetch(
      `${BASE}/${encodeURIComponent(scheduleId)}/runs/${encodeURIComponent(runId)}/cancel`,
      {
        method: 'POST',
        headers: getAuthHeaders(),
      }
    );
    return handleJsonResponse<ScheduledRunItem>(res);
  },

  async decideApproval(approvalId: string, approved: boolean): Promise<{ approval_token?: string }> {
    const action = approved ? 'approve' : 'reject';
    const res = await fetch(
      `${APP_CONFIG.apiBaseUrl}/inference/approvals/${encodeURIComponent(approvalId)}/${action}`,
      {
        method: 'POST',
        headers: getAuthHeaders(),
      }
    );
    return handleJsonResponse<{ approval_token?: string }>(res);
  },
};
