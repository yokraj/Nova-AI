import React, { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  FileText,
  Globe,
  ListChecks,
  Search,
  ShieldCheck,
  Sparkles,
  Wrench,
  XCircle,
} from 'lucide-react';
import { cn } from '@/utils/cn';
import type { ActivityStageId, ActivityStep } from '../types/activity';

interface ThinkingIndicatorProps {
  stage?: string;
  steps?: ActivityStep[];
  isComplete?: boolean;
  className?: string;
}

const STAGE_ICON: Record<ActivityStageId, React.ComponentType<{ className?: string }>> = {
  understanding: Sparkles,
  thinking: Brain,
  recalling_context: Brain,
  searching: Search,
  reading_files: FileText,
  examining_code: Code2,
  researching: Globe,
  planning: ListChecks,
  performing_action: Wrench,
  analyzing_results: Search,
  verifying: ShieldCheck,
  preparing_answer: Sparkles,
};

function renderStepIcon(step: ActivityStep, reduceMotion: boolean | null) {
  if (step.status === 'done') {
    return <Check className="w-3.5 h-3.5 text-emerald-400/80 shrink-0" />;
  }
  if (step.status === 'error') {
    return <AlertCircle className="w-3.5 h-3.5 text-rose-400/90 shrink-0" />;
  }
  if (step.status === 'cancelled') {
    return <XCircle className="w-3.5 h-3.5 text-neutral-400 shrink-0" />;
  }
  const Icon = STAGE_ICON[step.stage] || Brain;
  return (
    <Icon
      className={cn(
        'w-3.5 h-3.5 text-orange-300/90 shrink-0',
        !reduceMotion && 'animate-pulse'
      )}
    />
  );
}

function getSummaryLabel(steps: ActivityStep[], isComplete: boolean): string {
  if (!isComplete) {
    const active = [...steps].reverse().find((s) => s.status === 'active') ?? steps[steps.length - 1];
    return active?.label || 'Thinking through the problem';
  }
  const hasError = steps.some((s) => s.status === 'error');
  const hasCancel = steps.some((s) => s.status === 'cancelled');
  if (hasCancel) return 'Stopped';
  if (hasError) return 'Completed with issues';
  const memoryStep = steps.find((s) => s.stage === 'recalling_context' && s.detail);
  if (memoryStep?.detail) {
    return `Thought · ${memoryStep.detail}`;
  }
  const meaningfulCount = steps.filter(
    (s) => s.stage !== 'understanding' && s.stage !== 'preparing_answer'
  ).length;
  return meaningfulCount > 1 ? `Completed ${meaningfulCount} steps` : 'Thought';
}

export const ThinkingIndicator: React.FC<ThinkingIndicatorProps> = ({
  stage,
  steps,
  isComplete = false,
  className,
}) => {
  const reduceMotion = useReducedMotion();
  const [expanded, setExpanded] = useState(!isComplete);

  const effectiveSteps: ActivityStep[] =
    steps && steps.length > 0
      ? steps
      : [
          {
            id: 'active',
            stage: stage === 'UNDERSTANDING' ? 'understanding' : 'thinking',
            label:
              stage === 'UNDERSTANDING'
                ? 'Understanding your question'
                : 'Thinking through the problem',
            status: isComplete ? 'done' : 'active',
            timestamp: 0,
          },
        ];

  const isExpanded = isComplete ? expanded : true;
  const summaryLabel = getSummaryLabel(effectiveSteps, isComplete);
  const canToggle = isComplete && effectiveSteps.length > 0;

  return (
    <div className={cn('my-1.5 text-[13px] text-neutral-400', className)}>
      {canToggle ? (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1.5 px-2 py-1 -ml-2 rounded-lg hover:bg-white/[0.05] text-neutral-400 hover:text-neutral-200 transition-colors cursor-pointer"
        >
          {isExpanded ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="font-medium text-neutral-300/90">{summaryLabel}</span>
        </button>
      ) : (
        <div className="inline-flex items-center gap-2 py-0.5 text-neutral-300/90">
          {!reduceMotion && (
            <span className="relative flex h-2 w-2 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-orange-400/60 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-orange-400/90" />
            </span>
          )}
          <span className="font-medium">{summaryLabel}</span>
        </div>
      )}

      <AnimatePresence initial={false}>
        {isExpanded && effectiveSteps.length > (canToggle ? 0 : 1) && (
          <motion.ul
            initial={reduceMotion ? false : { opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={reduceMotion ? undefined : { opacity: 0, height: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.16, ease: 'easeOut' }}
            className="mt-1.5 ml-1 pl-3 border-l border-white/[0.08] space-y-1 overflow-hidden"
          >
            {effectiveSteps.map((step) => (
              <li
                key={step.id}
                className={cn(
                  'flex items-center gap-2 text-[12px] leading-5',
                  step.status === 'active'
                    ? 'text-neutral-200'
                    : step.status === 'error'
                      ? 'text-rose-300/90'
                      : 'text-neutral-400'
                )}
              >
                {renderStepIcon(step, reduceMotion)}
                <span>{step.label}</span>
                {step.detail && (
                  <span className="text-[11px] text-neutral-500">· {step.detail}</span>
                )}
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
};

export default ThinkingIndicator;
