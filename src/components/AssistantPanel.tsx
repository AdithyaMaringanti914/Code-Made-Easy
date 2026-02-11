import { useState } from 'react';
import { useAppStore, type Role } from '@/store/useAppStore';
import { cn } from '@/lib/utils';
import { Send, Sparkles, Shield, Bug, BookOpen, FlaskConical, Rocket, GraduationCap } from 'lucide-react';
import { Input } from '@/components/ui/input';
import PatchPreview from '@/components/PatchPreview';

const roleTabs: Record<Role, { label: string; icon: React.ElementType }[]> = {
  developer: [
    { label: 'Refactor', icon: Sparkles },
    { label: 'Debug', icon: Bug },
    { label: 'Explain', icon: BookOpen },
  ],
  tester: [
    { label: 'Tests', icon: FlaskConical },
    { label: 'Coverage', icon: Shield },
    { label: 'Edge Cases', icon: Bug },
  ],
  deployer: [
    { label: 'Infra', icon: Shield },
    { label: 'CI/CD', icon: Rocket },
    { label: 'Risk', icon: Bug },
  ],
  beginner: [
    { label: 'Tutorial', icon: GraduationCap },
    { label: 'Prompts', icon: Sparkles },
    { label: 'Simplify', icon: BookOpen },
  ],
};

const dummyMessages = [
  { role: 'assistant' as const, content: 'Hello! I can help you refactor, debug, or explain your code. What would you like to work on?' },
  { role: 'user' as const, content: 'Can you suggest improvements for the analyzeCode function?' },
  { role: 'assistant' as const, content: 'I\'d suggest extracting the tokenization and parsing into separate modules. The complexity calculation could benefit from memoization. Here\'s a refactored version...' },
];

const AssistantPanel = () => {
  const { activeRole, theme } = useAppStore();
  const [activeTab, setActiveTab] = useState(0);
  const tabs = roleTabs[activeRole];
  const isLight = theme === 'light';

  return (
    <div className={cn(
      'h-full flex flex-col w-[320px] border-l',
      isLight ? 'border-gray-200 bg-gray-50/30' : 'border-white/5 bg-white/[0.01]'
    )}>
      {/* Header */}
      <div className={cn('px-4 h-10 flex items-center border-b', isLight ? 'border-gray-200' : 'border-white/5')}>
        <Sparkles className={cn('w-3.5 h-3.5 mr-2', isLight ? 'text-blue-500' : 'text-indigo-400')} />
        <span className={cn('text-xs font-medium', isLight ? 'text-gray-600' : 'text-white/70')}>AI Assistant</span>
      </div>

      {/* Role tabs */}
      <div className={cn('flex border-b', isLight ? 'border-gray-200' : 'border-white/5')}>
        {tabs.map((tab, i) => (
          <button
            key={tab.label}
            onClick={() => setActiveTab(i)}
            className={cn(
              'flex-1 flex items-center justify-center gap-1.5 h-9 text-[11px] font-medium transition-colors',
              activeTab === i
                ? isLight ? 'text-gray-900 border-b border-blue-500' : 'text-white border-b border-indigo-500'
                : isLight ? 'text-gray-400 hover:text-gray-600' : 'text-white/30 hover:text-white/50'
            )}
          >
            <tab.icon className="w-3 h-3" />
            {tab.label}
          </button>
        ))}
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {dummyMessages.map((msg, i) => (
          <div
            key={i}
            className={cn(
              'rounded-lg px-3 py-2 text-xs leading-relaxed',
              msg.role === 'assistant'
                ? isLight ? 'bg-gray-100 text-gray-700' : 'bg-white/5 text-white/70'
                : isLight ? 'bg-blue-50 text-blue-800 ml-4' : 'bg-indigo-500/10 text-indigo-200/80 ml-4'
            )}
          >
            {msg.content}
          </div>
        ))}
        <PatchPreview />
      </div>

      {/* Input */}
      <div className={cn('p-3 border-t', isLight ? 'border-gray-200' : 'border-white/5')}>
        <div className="relative">
          <Input
            placeholder="Ask AI anything..."
            className={cn(
              'pr-10 h-9 text-xs',
              isLight
                ? 'bg-white border-gray-200 text-gray-700 placeholder:text-gray-400 focus-visible:ring-blue-500/30'
                : 'bg-white/5 border-white/10 text-white/70 placeholder:text-white/20 focus-visible:ring-indigo-500/30'
            )}
          />
          <button className={cn(
            'absolute right-2 top-1/2 -translate-y-1/2 transition-colors',
            isLight ? 'text-blue-500 hover:text-blue-600' : 'text-indigo-400 hover:text-indigo-300'
          )}>
            <Send className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};

export default AssistantPanel;
