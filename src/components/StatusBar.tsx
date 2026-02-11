import { useAppStore, type Role } from '@/store/useAppStore';
import { GitBranch, Wifi, AlertCircle, KeyRound } from 'lucide-react';
import { cn } from '@/lib/utils';

const roleLabels: Record<Role, string> = {
  developer: 'Developer',
  tester: 'Tester',
  deployer: 'Deployer',
  beginner: 'Beginner',
};

const roleAccentBg: Record<Role, string> = {
  developer: 'bg-indigo-600',
  tester: 'bg-emerald-600',
  deployer: 'bg-orange-600',
  beginner: 'bg-pink-600',
};

const StatusBar = () => {
  const { activeRole, theme, isOffline, authStatus } = useAppStore();
  const isLight = theme === 'light';
  const connectionLabel = isOffline ? 'Offline' : 'Connected';
  const connectionClass = isOffline ? 'text-amber-500' : 'text-emerald-500';
  const authLabel =
    authStatus.checking ? 'Auth checking' :
    authStatus.online ? 'Auth online' :
    'Auth offline';
  const authClass =
    authStatus.checking ? 'text-blue-500 animate-pulse' :
    authStatus.online ? 'text-emerald-500' :
    'text-amber-500';

  return (
    <div className={cn(
      'h-6 flex items-center justify-between px-3 border-t text-[11px]',
      isLight ? 'bg-gray-50 border-gray-200' : 'bg-white/[0.02] border-white/5'
    )}>
      <div className="flex items-center gap-3">
        <span className={`px-2 py-0.5 rounded text-white text-[10px] font-medium ${roleAccentBg[activeRole]}`}>
          {roleLabels[activeRole]}
        </span>
        <span className={cn('flex items-center gap-1', isLight ? 'text-gray-400' : 'text-white/40')}>
          <GitBranch className="w-3 h-3" /> main
        </span>
        <span className={cn('font-mono', isLight ? 'text-gray-400' : 'text-white/30')}>GPT-5.2</span>
      </div>
      <div className="flex items-center gap-3">
        <span className={isLight ? 'text-gray-400' : 'text-white/30'}>Node 20.x</span>
        <span className={cn('flex items-center gap-1', connectionClass)}>
          <Wifi className="w-3 h-3" /> {connectionLabel}
        </span>
        <span className={cn('flex items-center gap-1', authClass)}>
          <KeyRound className="w-3 h-3" /> {authLabel}
        </span>
        <span className={cn('flex items-center gap-1', isLight ? 'text-gray-400' : 'text-white/30')}>
          <AlertCircle className="w-3 h-3" /> 0 errors
        </span>
      </div>
    </div>
  );
};

export default StatusBar;
