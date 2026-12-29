import React from 'react';
import { AppWindow, Cpu, FileText, Sparkles } from 'lucide-react';
import redPandaImg from '@/assets/red-panda-core.jpg';

interface ConversationEmptyStateProps {
  onSelectPrompt: (prompt: string) => void;
}

const STARTERS = [
  { label: 'Show my system info', prompt: 'Show my system info (hostname, CPU, and RAM).', icon: Cpu },
  { label: 'Open Notepad', prompt: 'Open Notepad on my computer.', icon: AppWindow },
  { label: 'List installed apps', prompt: 'What applications are installed?', icon: FileText },
  { label: 'Explain how you work', prompt: 'Explain how Nova AI works locally in one short paragraph.', icon: Sparkles },
];

export const ConversationEmptyState: React.FC<ConversationEmptyStateProps> = ({
  onSelectPrompt,
}) => {
  return (
    <div className="min-h-[60vh] flex flex-col items-center justify-center text-center px-4">
      <img
        src={redPandaImg}
        alt="Nova AI"
        className="w-12 h-12 rounded-full object-cover border border-orange-400/30 mb-4"
      />
      <h2 className="text-2xl sm:text-3xl font-semibold text-white tracking-tight mb-6">
        What can I help with?
      </h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full max-w-xl">
        {STARTERS.map((s) => {
          const Icon = s.icon;
          return (
            <button
              key={s.label}
              type="button"
              onClick={() => onSelectPrompt(s.prompt)}
              className="flex items-center space-x-2.5 px-3.5 py-2.5 rounded-2xl bg-[#2f2f2f]/70 hover:bg-[#2f2f2f] border border-white/[0.06] hover:border-white/[0.14] text-left text-sm text-neutral-200 transition-colors cursor-pointer"
            >
              <Icon className="w-4 h-4 text-orange-400 shrink-0" />
              <span className="truncate">{s.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default ConversationEmptyState;
