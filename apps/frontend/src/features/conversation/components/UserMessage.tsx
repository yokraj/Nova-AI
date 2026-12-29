import React from 'react';
import { Paperclip } from 'lucide-react';
import { cn } from '@/utils/cn';
import { ConversationMessage } from '../types/message';

export const UserMessage: React.FC<{ message: ConversationMessage; className?: string }> = ({
  message,
  className,
}) => {
  return (
    <div className={cn('flex flex-col items-end my-5 group', className)}>
      <div className="max-w-[78%] sm:max-w-[70%] px-4 py-2.5 rounded-3xl bg-[#2f2f2f] text-[#ececec] text-[15px] leading-relaxed whitespace-pre-wrap break-words">
        {message.content}
      </div>

      {message.attachments && message.attachments.length > 0 && (
        <div className="flex items-center justify-end flex-wrap gap-1.5 mt-1.5">
          {message.attachments.map((att) => (
            <div
              key={att.id}
              className="px-2.5 py-1 rounded-lg bg-[#2f2f2f] border border-white/[0.08] text-xs text-neutral-300 flex items-center space-x-1.5"
            >
              <Paperclip className="w-3 h-3 text-neutral-400" />
              <span className="truncate max-w-[160px]">{att.name}</span>
            </div>
          ))}
        </div>
      )}

      <span className="text-[11px] text-neutral-500 mt-1 mr-1 opacity-0 group-hover:opacity-100 transition-opacity select-none">
        {message.timestamp}
      </span>
    </div>
  );
};

export default UserMessage;
