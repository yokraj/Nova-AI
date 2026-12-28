import { ToolResult } from '../../ai-runtime/types/toolResult';
import { SwarmTask } from '../types/swarm';

export type TaskVerificationStatus = 'VERIFIED' | 'FAILED' | 'INCONCLUSIVE';

export interface TaskVerificationResult {
  status: TaskVerificationStatus;
  reason: string;
  evidenceSummary: string;
}

/**
 * Deterministic post-execution verifier for Swarm task outputs.
 * Never converts missing, ambiguous, or malformed evidence into success.
 * Keeps verification strictly separate from execution and approval.
 */
export function verifySwarmTaskResult(
  task: Pick<SwarmTask, 'taskId' | 'title' | 'toolName' | 'toolArguments'>,
  result: ToolResult | null | undefined
): TaskVerificationResult {
  if (!result || typeof result !== 'object') {
    return {
      status: 'FAILED',
      reason: 'MALFORMED_TOOL_RESULT',
      evidenceSummary: `Task "${task.title}" returned a malformed or null tool result.`,
    };
  }

  if (result.success !== true) {
    return {
      status: 'FAILED',
      reason: result.errorReason || 'TOOL_EXECUTION_FAILED',
      evidenceSummary: result.errorReason || `Tool "${result.toolName}" reported failure.`,
    };
  }

  if (result.verifiedState === false) {
    return {
      status: 'INCONCLUSIVE',
      reason: 'UNVERIFIED_TOOL_STATE',
      evidenceSummary: `Tool "${result.toolName}" returned success without verified state evidence.`,
    };
  }

  const toolName = task.toolName || result.toolName;
  const data = result.data && typeof result.data === 'object' ? (result.data as Record<string, unknown>) : null;
  const summary = typeof result.observationSummary === 'string' ? result.observationSummary.trim() : '';

  switch (toolName) {
    case 'system.get_info': {
      if (!summary && !data) {
        return {
          status: 'INCONCLUSIVE',
          reason: 'MISSING_SYSTEM_INFO_EVIDENCE',
          evidenceSummary: 'system.get_info returned no summary or structured data.',
        };
      }
      return {
        status: 'VERIFIED',
        reason: 'SYSTEM_INFO_VERIFIED',
        evidenceSummary: summary || 'System info payload received.',
      };
    }

    case 'system.process_list': {
      if (!summary && !data && !Array.isArray(result.data)) {
        return {
          status: 'INCONCLUSIVE',
          reason: 'MISSING_PROCESS_LIST_EVIDENCE',
          evidenceSummary: 'system.process_list returned no process list evidence.',
        };
      }
      return {
        status: 'VERIFIED',
        reason: 'PROCESS_LIST_VERIFIED',
        evidenceSummary: summary || 'Process list payload received.',
      };
    }

    case 'filesystem.read_file': {
      const hasPath = typeof data?.path === 'string' && data.path.trim().length > 0;
      const hasContent = typeof data?.content === 'string';
      if (!hasPath && !hasContent) {
        return {
          status: 'INCONCLUSIVE',
          reason: 'MISSING_FILE_READ_EVIDENCE',
          evidenceSummary: 'filesystem.read_file returned neither target path nor file content.',
        };
      }
      return {
        status: 'VERIFIED',
        reason: 'FILE_READ_VERIFIED',
        evidenceSummary: summary || `Verified read evidence for ${String(data?.path ?? 'file')}.`,
      };
    }

    case 'filesystem.create_directory':
    case 'filesystem.create_file':
    case 'filesystem.write_file': {
      const hasPath = typeof data?.path === 'string' && data.path.trim().length > 0;
      if (!hasPath || result.verifiedState !== true) {
        return {
          status: 'INCONCLUSIVE',
          reason: 'MISSING_FILESYSTEM_WRITE_EVIDENCE',
          evidenceSummary: `${toolName} lacked verified target path evidence.`,
        };
      }
      return {
        status: 'VERIFIED',
        reason: 'FILESYSTEM_WRITE_VERIFIED',
        evidenceSummary: summary || `Verified ${toolName} on ${String(data.path)}.`,
      };
    }

    default:
      if (!summary && !data) {
        return {
          status: 'INCONCLUSIVE',
          reason: 'NO_VERIFICATION_EVIDENCE',
          evidenceSummary: `No verifiable evidence returned for tool "${toolName}".`,
        };
      }
      return {
        status: 'INCONCLUSIVE',
        reason: 'UNKNOWN_TOOL_VERIFIER',
        evidenceSummary: `No dedicated verifier registered for tool "${toolName}".`,
      };
  }
}
