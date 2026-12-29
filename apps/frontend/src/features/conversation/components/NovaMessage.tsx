import React from 'react';
import { Bot } from 'lucide-react';
import { cn } from '@/utils/cn';
import { ConversationMessage, ResponseBlock } from '../types/message';
import CodeBlock from './CodeBlock';
import TableBlock from './TableBlock';
import CitationsBlock from './CitationsBlock';
import ThinkingIndicator from './ThinkingIndicator';
import ResponseToolbar from './ResponseToolbar';
import ToolActivity from './ToolActivity';
import MissionActivity from './MissionActivity';
import ApprovalActivity from './ApprovalActivity';
import novaCoreImg from '@/assets/red-panda-core.jpg';

interface NovaMessageProps {
  message: ConversationMessage;
  onRegenerate?: () => void;
  onApproveAction?: (approvalId: string) => void;
  onRejectAction?: (approvalId: string) => void;
  className?: string;
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let k = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(text.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={k++} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={k++}
          className="px-1.5 py-0.5 rounded bg-white/[0.08] text-orange-200 font-mono text-[13px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={k++}>{token.slice(1, -1)}</em>);
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    parts.push(text.slice(last));
  }
  return parts;
}

const MarkdownText: React.FC<{ content: string }> = ({ content }) => {
  const lines = content.split('\n');
  const nodes: React.ReactNode[] = [];
  let listItems: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let key = 0;

  const flushList = () => {
    if (listItems.length === 0) return;
    if (listType === 'ol') {
      nodes.push(
        <ol key={key++} className="list-decimal pl-5 space-y-1 text-[#ececec]">
          {listItems.map((it, idx) => (
            <li key={idx}>{renderInlineMarkdown(it)}</li>
          ))}
        </ol>
      );
    } else {
      nodes.push(
        <ul key={key++} className="list-disc pl-5 space-y-1 text-[#ececec]">
          {listItems.map((it, idx) => (
            <li key={idx}>{renderInlineMarkdown(it)}</li>
          ))}
        </ul>
      );
    }
    listItems = [];
    listType = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (!trimmed) {
      flushList();
      continue;
    }

    if (trimmed.startsWith('### ')) {
      flushList();
      nodes.push(
        <h3 key={key++} className="text-[15px] font-semibold text-white mt-3 mb-1">
          {renderInlineMarkdown(trimmed.slice(4))}
        </h3>
      );
    } else if (trimmed.startsWith('## ')) {
      flushList();
      nodes.push(
        <h2 key={key++} className="text-base font-semibold text-white mt-3 mb-1">
          {renderInlineMarkdown(trimmed.slice(3))}
        </h2>
      );
    } else if (trimmed.startsWith('# ')) {
      flushList();
      nodes.push(
        <h1 key={key++} className="text-lg font-semibold text-white mt-3 mb-1">
          {renderInlineMarkdown(trimmed.slice(2))}
        </h1>
      );
    } else if (/^[-*•]\s+/.test(trimmed)) {
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(trimmed.replace(/^[-*•]\s+/, ''));
    } else if (/^\d+\.\s+/.test(trimmed)) {
      if (listType && listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(trimmed.replace(/^\d+\.\s+/, ''));
    } else {
      flushList();
      nodes.push(
        <p key={key++} className="leading-7 text-[#ececec]">
          {renderInlineMarkdown(trimmed)}
        </p>
      );
    }
  }
  flushList();

  return <div className="space-y-2 text-[15px]">{nodes}</div>;
};

export const NovaMessage: React.FC<NovaMessageProps> = ({
  message,
  onRegenerate,
  onApproveAction,
  onRejectAction,
  className,
}) => {
  const handleCopyMessage = () => {
    const fullText = message.blocks
      ? message.blocks.map((b) => b.content || (b.codeData ? b.codeData.code : '')).join('\n\n')
      : message.content;
    void navigator.clipboard.writeText(fullText);
  };

  return (
    <div className={cn('flex items-start space-x-3.5 my-6 group', className)}>
      {/* Minimal Red Panda Avatar */}
      <div className="w-7 h-7 rounded-full overflow-hidden shrink-0 border border-white/10 mt-0.5">
        <img src={novaCoreImg} alt="Nova" className="w-full h-full object-cover" />
      </div>

      {/* Unboxed Clean Assistant Message */}
      <div className="flex-1 min-w-0 space-y-2.5">
        {(message.status === 'thinking' || message.status === 'streaming') && (
          <ThinkingIndicator
            stage={message.thinkingStage}
            steps={message.activitySteps}
            isComplete={false}
          />
        )}

        {(message.status === 'complete' || message.status === 'error') &&
          message.activitySteps &&
          message.activitySteps.length > 0 && (
          <ThinkingIndicator
            steps={message.activitySteps}
            isComplete={true}
          />
        )}

        {(!message.blocks || message.blocks.length === 0) && message.content && (
          <MarkdownText content={message.content} />
        )}

        {message.blocks &&
          message.blocks.map((block: ResponseBlock) => {
            switch (block.type) {
              case 'text':
              case 'markdown':
                return block.content ? (
                  <MarkdownText key={block.id} content={block.content} />
                ) : null;

              case 'code':
                return block.codeData ? <CodeBlock key={block.id} data={block.codeData} /> : null;

              case 'table':
                return block.tableData ? <TableBlock key={block.id} data={block.tableData} /> : null;

              case 'citation':
                return block.citationsData ? (
                  <CitationsBlock key={block.id} citations={block.citationsData} />
                ) : null;

              case 'tool_activity':
                return block.toolData ? <ToolActivity key={block.id} data={block.toolData} /> : null;

              case 'agent_activity':
                return block.agentData ? (
                  <div
                    key={block.id}
                    className="p-3 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs font-mono space-y-1.5"
                  >
                    <div className="flex items-center space-x-2 text-orange-300 font-semibold">
                      <Bot className="w-3.5 h-3.5" />
                      <span>
                        {block.agentData.agentName} ({block.agentData.division})
                      </span>
                    </div>
                    <div className="text-neutral-300 font-sans">{block.agentData.task}</div>
                  </div>
                ) : null;

              case 'mission':
                return block.missionData ? (
                  <MissionActivity key={block.id} data={block.missionData} />
                ) : null;

              case 'approval':
                return block.approvalData ? (
                  <ApprovalActivity
                    key={block.id}
                    data={block.approvalData}
                    onApprove={() => onApproveAction?.(block.approvalData!.id)}
                    onReject={() => onRejectAction?.(block.approvalData!.id)}
                  />
                ) : null;

              default:
                return null;
            }
          })}

        {message.status !== 'thinking' && (
          <div className="flex items-center justify-between pt-0.5">
            <ResponseToolbar onCopy={handleCopyMessage} onRegenerate={onRegenerate} />
            <span className="text-[11px] text-neutral-500 opacity-0 group-hover:opacity-100 transition-opacity select-none">
              {message.timestamp}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

export default NovaMessage;
