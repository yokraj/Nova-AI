import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Box, CalendarClock, FileText, Globe, Monitor, Search, Sparkles } from 'lucide-react';

interface CapabilityCard {
  title: string;
  description: string;
  route: string;
  badge: string;
  Icon: React.ComponentType<{ className?: string }>;
}

const CAPABILITIES: CapabilityCard[] = [
  {
    title: 'Browser Automation',
    description: 'Chrome CDP multi-step navigation, extraction, tab control, safe downloads, and approval-gated form submission.',
    route: '/computer-control',
    badge: 'V2.4',
    Icon: Globe,
  },
  {
    title: 'Desktop Automation',
    description: 'Windows application launch, window management, keyboard/mouse input, and screenshot grounding via Native Bridge.',
    route: '/computer-control',
    badge: 'Local Guard',
    Icon: Monitor,
  },
  {
    title: 'Proactive Schedules',
    description: 'Persistent recurring and one-time tasks with timezone/DST support, crash recovery, and live notifications.',
    route: '/schedules',
    badge: 'V2.5.4',
    Icon: CalendarClock,
  },
  {
    title: 'Research & Memory',
    description: 'Local vector search, persistent conversation memory, and knowledge graph exploration.',
    route: '/memory',
    badge: 'Local RAG',
    Icon: Search,
  },
  {
    title: 'Document & Code Operations',
    description: 'Workspace-contained file reading, AST code inspection, and multi-step workflow execution.',
    route: '/workflows',
    badge: 'Workspace',
    Icon: FileText,
  },
  {
    title: 'Blender 3D Integration (Optional)',
    description: 'Independent optional Blender scene, mesh, material, and render automation adapter.',
    route: '/skills',
    badge: 'Optional',
    Icon: Box,
  },
];

export const CapabilitiesPage: React.FC = () => {
  const navigate = useNavigate();

  return (
    <div className="space-y-6">
      <div className="border-b border-white/[0.08] pb-4">
        <h1 className="text-xl font-semibold text-slate-100 tracking-tight">Capabilities</h1>
        <p className="text-xs text-slate-400 mt-1">
          Integrated local-first tools and optional adapters available to Nova.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {CAPABILITIES.map((cap) => {
          const Icon = cap.Icon;
          return (
            <button
              key={cap.title}
              type="button"
              onClick={() => navigate(cap.route)}
              className="p-5 rounded-2xl bg-white/[0.03] hover:bg-white/[0.05] border border-white/[0.08] hover:border-orange-500/40 text-left transition-all space-y-3 cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <div className="p-2 rounded-xl bg-orange-500/15 text-orange-300">
                  <Icon className="w-4 h-4" />
                </div>
                <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-white/[0.06] text-slate-300">
                  {cap.badge}
                </span>
              </div>
              <div>
                <div className="text-sm font-semibold text-slate-100">{cap.title}</div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">{cap.description}</p>
              </div>
            </button>
          );
        })}
      </div>

      <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/[0.06] flex items-center justify-between">
        <div className="flex items-center space-x-2 text-xs text-slate-400">
          <Sparkles className="w-4 h-4 text-orange-400" />
          <span>All mutating capabilities enforce ServerApprovalManager authorization and workspace boundaries.</span>
        </div>
      </div>
    </div>
  );
};

export default CapabilitiesPage;
