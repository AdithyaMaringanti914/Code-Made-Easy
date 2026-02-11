import { useAppStore, type Role } from '@/store/useAppStore';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  FolderTree, GitBranch, Users, Puzzle, Settings,
  PanelLeftClose, PanelLeft, ChevronRight, ChevronDown, Folder, FileText, FolderOpen,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';
import { workspaceService } from '@/workspace/workspaceService';
import type { FileNode } from '@/workspace/domain';

const roleAccent: Record<Role, string> = {
  developer: 'bg-indigo-500',
  tester: 'bg-emerald-500',
  deployer: 'bg-orange-500',
  beginner: 'bg-pink-500',
};

const navItems = [
  { icon: FolderTree, label: 'Explorer', id: 'explorer' },
  { icon: GitBranch, label: 'Source Control', id: 'git' },
  { icon: Users, label: 'Roles Dashboard', id: 'roles' },
  { icon: Puzzle, label: 'Extensions', id: 'extensions' },
  { icon: Settings, label: 'Settings', id: 'settings' },
];

const Sidebar = () => {
  const { activeRole, sidebarCollapsed, toggleSidebar, theme, workspaceSnapshot } = useAppStore();
  const { workspace, fileTreeTruncated, lastError } = workspaceSnapshot;
  const projectRoot = workspace.activeProject?.rootPath ?? null;
  const fileTree = workspace.activeProject?.fileTree ?? [];
  const [activeNav, setActiveNav] = useState('explorer');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const isLight = theme === 'light';

  useEffect(() => {
    if (!lastError) return;
    toast({ title: 'Desktop IDE error', description: lastError, variant: 'destructive' });
  }, [lastError]);

  const rootLabel = useMemo(() => {
    if (!projectRoot) return 'Open a folder to start';
    const normalized = projectRoot.replace(/\\/g, '/');
    return normalized.split('/').pop() || projectRoot;
  }, [projectRoot]);

  const toggleExpanded = (p: string) => {
    setExpanded((s) => ({ ...s, [p]: !s[p] }));
  };

  const renderTree = (nodes: FileNode[], depth: number) => {
    return nodes.map((node) => {
      const isDir = node.type === 'directory';
      const isOpen = isDir ? Boolean(expanded[node.path]) : false;
      const padding = 10 + depth * 12;
      const label = basename(node.path);
      return (
        <div key={node.path}>
          <button
            type="button"
            onClick={() => {
              if (isDir) toggleExpanded(node.path);
              else void workspaceService.openFile(node.path);
            }}
            className={cn(
              'w-full flex items-center gap-2 h-7 rounded-md text-[12px] transition-colors px-2',
              isLight
                ? 'text-gray-600 hover:bg-gray-100'
                : 'text-white/70 hover:bg-white/5',
            )}
            style={{ paddingLeft: padding }}
          >
            {isDir ? (
              isOpen ? (
                <ChevronDown className="w-3.5 h-3.5 opacity-60" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 opacity-60" />
              )
            ) : (
              <span className="w-3.5" />
            )}
            {isDir ? (
              isOpen ? (
                <FolderOpen className="w-4 h-4 opacity-80" />
              ) : (
                <Folder className="w-4 h-4 opacity-70" />
              )
            ) : (
              <FileText className="w-4 h-4 opacity-60" />
            )}
            <span className="truncate">{label}</span>
          </button>
          {isDir && isOpen && node.children && node.children.length > 0 ? (
            <div>{renderTree(node.children, depth + 1)}</div>
          ) : null}
        </div>
      );
    });
  };

  return (
    <div className={cn(
      'flex border-r transition-all duration-300',
      isLight ? 'border-gray-200 bg-gray-50/50' : 'border-white/5 bg-white/[0.02]',
    )}>
      <div className="w-12 flex flex-col">
        <div className="flex-1 flex flex-col items-center py-2 gap-1">
          {navItems.map((item) => (
            <Tooltip key={item.id} delayDuration={0}>
              <TooltipTrigger asChild>
                <button
                  onClick={() => setActiveNav(item.id)}
                  className={cn(
                    'relative w-10 h-10 flex items-center justify-center rounded-lg transition-colors',
                    activeNav === item.id
                      ? isLight
                        ? 'text-gray-900 bg-gray-200/70'
                        : 'text-white bg-white/10'
                      : isLight
                        ? 'text-gray-400 hover:text-gray-600 hover:bg-gray-100'
                        : 'text-white/30 hover:text-white/60 hover:bg-white/5'
                  )}
                >
                  {activeNav === item.id && (
                    <span className={cn('absolute left-0 top-2 bottom-2 w-0.5 rounded-r', roleAccent[activeRole])} />
                  )}
                  <item.icon className="w-[18px] h-[18px]" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" className={cn(
                'text-xs',
                isLight ? 'bg-white border-gray-200 text-gray-700' : 'bg-[#1a1a2e] border-white/10 text-white/80'
              )}>
                {item.label}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>

        <div className="flex flex-col items-center pb-2">
          <Tooltip delayDuration={0}>
            <TooltipTrigger asChild>
              <button
                onClick={toggleSidebar}
                className={cn(
                  'w-10 h-10 flex items-center justify-center rounded-lg transition-colors',
                  isLight
                    ? 'text-gray-400 hover:text-gray-600 hover:bg-gray-100'
                    : 'text-white/30 hover:text-white/60 hover:bg-white/5'
                )}
              >
                {sidebarCollapsed ? <PanelLeft className="w-[18px] h-[18px]" /> : <PanelLeftClose className="w-[18px] h-[18px]" />}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className={cn(
              'text-xs',
              isLight ? 'bg-white border-gray-200 text-gray-700' : 'bg-[#1a1a2e] border-white/10 text-white/80'
            )}>
              Toggle Sidebar
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      {!sidebarCollapsed && (
        <div className={cn(
          'w-72 border-l flex flex-col',
          isLight ? 'border-gray-200 bg-white' : 'border-white/5 bg-[#07060e]'
        )}>
          <div className={cn(
            'h-10 flex items-center justify-between px-3 border-b',
            isLight ? 'border-gray-200' : 'border-white/5'
          )}>
            <div className={cn('text-[11px] uppercase tracking-wider font-medium', isLight ? 'text-gray-500' : 'text-white/40')}>
              {activeNav === 'explorer' ? 'Explorer' : navItems.find((n) => n.id === activeNav)?.label ?? 'Panel'}
            </div>
            {activeNav === 'explorer' && (
              <Button
                size="sm"
                variant="outline"
                className={cn(
                  'h-7 text-[11px]',
                  isLight ? 'bg-white border-gray-200 text-gray-700' : 'bg-white/5 border-white/10 text-white/80'
                )}
                onClick={() => void workspaceService.openProject()}
              >
                Open Folder
              </Button>
            )}
          </div>

          {activeNav === 'explorer' ? (
            <div className="flex-1 overflow-auto">
              <div className={cn('px-3 py-2 border-b', isLight ? 'border-gray-200' : 'border-white/5')}>
                <div className={cn('text-xs font-medium truncate', isLight ? 'text-gray-700' : 'text-white/80')}>
                  {rootLabel}
                </div>
                {fileTreeTruncated ? (
                  <div className={cn('text-[11px] mt-0.5', isLight ? 'text-amber-600' : 'text-amber-400')}>
                    Tree truncated for performance
                  </div>
                ) : null}
              </div>
              <div className="py-2">
                {fileTree.length === 0 ? (
                  <div className={cn('px-3 text-[12px]', isLight ? 'text-gray-400' : 'text-white/35')}>
                    Use Open Folder to load a workspace.
                  </div>
                ) : (
                  <div>{renderTree(fileTree, 0)}</div>
                )}
              </div>
            </div>
          ) : (
            <div className={cn('flex-1 p-3 text-[12px]', isLight ? 'text-gray-400' : 'text-white/35')}>
              Coming soon
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default Sidebar;

function basename(p: string) {
  const normalized = p.replace(/\\/g, '/');
  return normalized.split('/').pop() || p;
}
