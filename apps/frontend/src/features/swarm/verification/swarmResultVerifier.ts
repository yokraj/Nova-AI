import { ToolResult } from '../../ai-runtime/types/toolResult';
import { SwarmTask } from '../types/swarm';

export type TaskVerificationStatus = 'VERIFIED' | 'FAILED' | 'INCONCLUSIVE';

export interface TaskVerificationResult {
  status: TaskVerificationStatus;
  reason: string;
  evidenceSummary: string;
}

function normalizePathForCompare(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function pathsMatch(requested: string, actual: string): boolean {
  const reqNorm = normalizePathForCompare(requested).replace(/^\.\//, '');
  const actNorm = normalizePathForCompare(actual).replace(/^\.\//, '');
  if (!reqNorm || !actNorm) return false;
  if (actNorm === reqNorm) return true;
  // Allow relative requested path to match resolved absolute workspace path
  const isReqRelative = !reqNorm.startsWith('/') && !/^[a-z]:\//.test(reqNorm);
  if (isReqRelative && actNorm.endsWith(`/${reqNorm}`)) {
    return true;
  }
  return false;
}

/**
 * Deterministic post-execution verifier for Swarm task outputs.
 * Never converts missing, ambiguous, mismatched, or malformed evidence into success.
 * Keeps verification strictly separate from execution and approval.
 */
export function verifySwarmTaskResult(
  task: Pick<SwarmTask, 'taskId' | 'title' | 'toolName' | 'toolArguments'> & {
    expectedContent?: string;
  },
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
      const actualPath = typeof data?.path === 'string' && data.path.trim().length > 0 ? data.path.trim() : '';
      const hasContent = typeof data?.content === 'string';
      if (!actualPath && !hasContent) {
        return {
          status: 'INCONCLUSIVE',
          reason: 'MISSING_FILE_READ_EVIDENCE',
          evidenceSummary: 'filesystem.read_file returned neither target path nor file content.',
        };
      }
      const requestedPath =
        typeof task.toolArguments?.path === 'string' && task.toolArguments.path.trim().length > 0
          ? task.toolArguments.path.trim()
          : '';
      if (requestedPath && actualPath && !pathsMatch(requestedPath, actualPath)) {
        return {
          status: 'FAILED',
          reason: 'READ_PATH_MISMATCH',
          evidenceSummary: `Requested read path "${requestedPath}" did not match actual path "${actualPath}".`,
        };
      }
      const expectedContent =
        typeof task.expectedContent === 'string'
          ? task.expectedContent
          : typeof task.toolArguments?.expectedContent === 'string'
            ? task.toolArguments.expectedContent
            : undefined;
      if (expectedContent !== undefined) {
        if (!hasContent || data?.content !== expectedContent) {
          return {
            status: 'FAILED',
            reason: 'READ_CONTENT_MISMATCH',
            evidenceSummary: `Read content for "${actualPath || requestedPath}" did not match expected content.`,
          };
        }
      }
      return {
        status: 'VERIFIED',
        reason: 'FILE_READ_VERIFIED',
        evidenceSummary: summary || `Verified read evidence for ${actualPath || requestedPath || 'file'}.`,
      };
    }

    case 'filesystem.create_directory':
    case 'filesystem.create_file':
    case 'filesystem.write_file': {
      const actualPath = typeof data?.path === 'string' && data.path.trim().length > 0 ? data.path.trim() : '';
      if (!actualPath || result.verifiedState !== true) {
        return {
          status: 'INCONCLUSIVE',
          reason: 'MISSING_FILESYSTEM_WRITE_EVIDENCE',
          evidenceSummary: `${toolName} lacked verified target path evidence.`,
        };
      }
      const requestedPath =
        typeof task.toolArguments?.path === 'string' && task.toolArguments.path.trim().length > 0
          ? task.toolArguments.path.trim()
          : '';
      if (requestedPath && !pathsMatch(requestedPath, actualPath)) {
        return {
          status: 'FAILED',
          reason: 'WRITE_PATH_MISMATCH',
          evidenceSummary: `Requested path "${requestedPath}" did not match actual path "${actualPath}".`,
        };
      }
      if (toolName === 'filesystem.write_file' || toolName === 'filesystem.create_file') {
        const expectedContent =
          typeof task.expectedContent === 'string'
            ? task.expectedContent
            : typeof task.toolArguments?.expectedContent === 'string'
              ? task.toolArguments.expectedContent
              : undefined;
        if (expectedContent !== undefined && typeof data?.content === 'string' && data.content !== expectedContent) {
          return {
            status: 'FAILED',
            reason: 'WRITE_CONTENT_MISMATCH',
            evidenceSummary: `Written content for "${actualPath}" did not match expected content.`,
          };
        }
      }
      return {
        status: 'VERIFIED',
        reason: 'FILESYSTEM_WRITE_VERIFIED',
        evidenceSummary: summary || `Verified ${toolName} on ${actualPath}.`,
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
