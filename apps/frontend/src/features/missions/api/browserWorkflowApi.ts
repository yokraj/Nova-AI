import { APP_CONFIG } from '@/config/app.config';

export type BrowserWorkflowState =
  | 'PENDING'
  | 'RUNNING'
  | 'PAUSED'
  | 'AWAITING_AUTH'
  | 'AWAITING_APPROVAL'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface BrowserWorkflowStepItem {
  step_id: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  description: string;
  idempotent: boolean;
  consequential: boolean;
  status: 'pending' | 'completed' | 'failed' | 'blocked' | 'skipped';
  preview: string;
  approval_id?: string | null;
  attempts: number;
  error?: string | null;
}

export interface BrowserWorkflowStatus {
  workflowId: string;
  agentPlanId?: string | null;
  goal: string;
  state: BrowserWorkflowState;
  progressPercent: number;
  currentStepIndex: number;
  currentAction: string | null;
  steps: BrowserWorkflowStepItem[];
  pendingApprovalId: string | null;
  pendingActionPreview: string | null;
  authPrompt: string | null;
  recoveryExplanation: string | null;
  extractedResults: Array<Record<string, unknown>>;
  createdAt: number;
  updatedAt: number;
}

function getAuthHeaders(): HeadersInit {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('nova_auth_token') : null;
  if (!token) {
    throw new Error('Authentication required: sign in to access browser workflows.');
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
      // Preserve HTTP status text
    }
    throw new Error(`HTTP ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

const BASE = `${APP_CONFIG.apiBaseUrl}/browser-workflows`;

export const browserWorkflowApi = {
  async start(goal: string): Promise<BrowserWorkflowStatus> {
    const res = await fetch(`${BASE}/start`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ goal }),
    });
    return handleJsonResponse<BrowserWorkflowStatus>(res);
  },

  async list(): Promise<BrowserWorkflowStatus[]> {
    const res = await fetch(`${BASE}/`, {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    return handleJsonResponse<BrowserWorkflowStatus[]>(res);
  },

  async get(workflowId: string): Promise<BrowserWorkflowStatus> {
    const res = await fetch(`${BASE}/${encodeURIComponent(workflowId)}`, {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    return handleJsonResponse<BrowserWorkflowStatus>(res);
  },

  async pause(workflowId: string): Promise<BrowserWorkflowStatus> {
    const res = await fetch(`${BASE}/${encodeURIComponent(workflowId)}/pause`, {
      method: 'POST',
      headers: getAuthHeaders(),
    });
    return handleJsonResponse<BrowserWorkflowStatus>(res);
  },

  async resume(workflowId: string, approvalToken?: string): Promise<BrowserWorkflowStatus> {
    const res = await fetch(`${BASE}/${encodeURIComponent(workflowId)}/resume`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(approvalToken ? { approvalToken } : {}),
    });
    return handleJsonResponse<BrowserWorkflowStatus>(res);
  },

  async cancel(workflowId: string): Promise<BrowserWorkflowStatus> {
    const res = await fetch(`${BASE}/${encodeURIComponent(workflowId)}/cancel`, {
      method: 'POST',
      headers: getAuthHeaders(),
    });
    return handleJsonResponse<BrowserWorkflowStatus>(res);
  },
};
