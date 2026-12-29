import React, { useState, useRef, useEffect } from 'react';
import { ArrowUp, Mic, MicOff, Paperclip, Image as ImageIcon, Square, X } from 'lucide-react';
import { cn } from '@/utils/cn';
import { AttachmentFile } from '../types/message';

interface ConversationComposerProps {
  onSendMessage: (prompt: string, attachments?: AttachmentFile[]) => void;
  isStreaming: boolean;
  onStopStreaming: () => void;
  className?: string;
}

export const ConversationComposer: React.FC<ConversationComposerProps> = ({
  onSendMessage,
  isStreaming,
  onStopStreaming,
  className,
}) => {
  const [prompt, setPrompt] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [attachments, setAttachments] = useState<AttachmentFile[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  // Ctrl/Cmd+K focuses composer
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        textareaRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Auto-expand textarea height cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [prompt]);

  const handleSend = () => {
    if (!prompt.trim() && attachments.length === 0) return;
    onSendMessage(prompt, attachments.length > 0 ? attachments : undefined);
    setPrompt('');
    setAttachments([]);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleFilesSelected = (files: FileList | null, kind: 'pdf' | 'image') => {
    if (!files || files.length === 0) return;
    const added: AttachmentFile[] = Array.from(files).map((f) => ({
      id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: f.name,
      sizeBytes: f.size,
      type: kind === 'image' ? 'image' : 'pdf',
      status: 'ready',
    }));
    setAttachments((prev) => [...prev, ...added]);
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const toggleMic = () => {
    setIsRecording((prev) => !prev);
  };

  const canSend = Boolean(prompt.trim() || attachments.length > 0);

  return (
    <div className={cn('w-full space-y-2', className)}>
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        multiple
        onChange={(e) => {
          handleFilesSelected(e.target.files, 'pdf');
          e.target.value = '';
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        multiple
        onChange={(e) => {
          handleFilesSelected(e.target.files, 'image');
          e.target.value = '';
        }}
      />

      {attachments.length > 0 && (
        <div className="flex items-center flex-wrap gap-1.5 px-2">
          {attachments.map((att) => (
            <div
              key={att.id}
              className="px-2.5 py-1 rounded-xl bg-[#2f2f2f] border border-white/[0.08] text-xs text-neutral-200 flex items-center space-x-1.5"
            >
              <Paperclip className="w-3 h-3 text-neutral-400" />
              <span className="truncate max-w-[180px]">{att.name}</span>
              <button
                type="button"
                onClick={() => removeAttachment(att.id)}
                className="text-neutral-400 hover:text-rose-400 cursor-pointer"
                aria-label={`Remove ${att.name}`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* ChatGPT-Style Rounded Pill Composer */}
      <div className="rounded-3xl bg-[#2f2f2f] border border-white/[0.08] focus-within:border-white/[0.18] transition-colors px-3 py-2.5 shadow-sm">
        <textarea
          ref={textareaRef}
          rows={1}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder="Message Nova..."
          className="w-full bg-transparent text-[15px] text-[#ececec] placeholder-neutral-400 focus:outline-none px-2 py-1 resize-none leading-6 max-h-[200px]"
        />

        <div className="flex items-center justify-between pt-1.5 px-1">
          <div className="flex items-center space-x-1">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Attach file"
              aria-label="Attach file"
              className="p-2 rounded-full text-neutral-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <Paperclip className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              title="Attach image or screenshot"
              aria-label="Attach image"
              className="p-2 rounded-full text-neutral-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <ImageIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={toggleMic}
              title="Voice input"
              aria-label="Voice input"
              className={cn(
                'p-2 rounded-full transition-colors cursor-pointer',
                isRecording
                  ? 'bg-orange-500/20 text-orange-400 animate-pulse'
                  : 'text-neutral-400 hover:text-white hover:bg-white/[0.08]'
              )}
            >
              {isRecording ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
          </div>

          <div className="flex items-center">
            {isStreaming ? (
              <button
                type="button"
                onClick={onStopStreaming}
                title="Stop generating"
                aria-label="Stop generating"
                className="w-8 h-8 rounded-full bg-white text-black hover:bg-neutral-200 flex items-center justify-center transition-colors cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                disabled={!canSend}
                onClick={handleSend}
                title="Send message"
                aria-label="Send message"
                className={cn(
                  'w-8 h-8 rounded-full flex items-center justify-center transition-colors',
                  canSend
                    ? 'bg-white text-black hover:bg-neutral-200 cursor-pointer'
                    : 'bg-white/15 text-neutral-500 cursor-not-allowed'
                )}
              >
                <ArrowUp className="w-4 h-4 stroke-[2.5]" />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="text-center text-[11px] text-neutral-500 select-none">
        Nova runs locally with Qwen3. Desktop actions always require your approval.
      </div>
    </div>
  );
};

export default ConversationComposer;
