import { useEffect, useMemo, useState } from 'react';
import Editor from '@monaco-editor/react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/store/useAppStore';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import { toast } from '@/hooks/use-toast';
import { workspaceService } from '@/workspace/workspaceService';

function basename(p: string) {
  const normalized = p.replace(/\\/g, '/');
  return normalized.split('/').pop() || p;
}

const EditorPanel = () => {
  const { workspaceSnapshot } = useAppStore();
  const { workspace, activeFilePath, activeSession, lastError } = workspaceSnapshot;
  const [bottomTab, setBottomTab] = useState('terminal');
  const { theme } = useAppStore();
  const isLight = theme === 'light';
  const openSessions = workspace.openEditorSessions;

  const editorValue = useMemo(() => {
    if (!activeSession) return '';
    return activeSession.content ?? '';
  }, [activeSession]);

  const editorLanguage = useMemo(() => {
    if (!activeSession) return 'plaintext';
    return activeSession.language;
  }, [activeSession]);

  useEffect(() => {
    if (!lastError) return;
    toast({ title: 'Desktop IDE error', description: lastError, variant: 'destructive' });
  }, [lastError]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const isSave = (e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S');
      if (!isSave) return;
      e.preventDefault();
      void workspaceService.saveActiveFile().then((ok) => {
        if (ok) toast({ title: 'Saved', description: activeFilePath ? basename(activeFilePath) : '' });
      });
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [activeFilePath]);

  return (
    <ResizablePanelGroup direction="vertical" className="h-full">
      <ResizablePanel defaultSize={70} minSize={30}>
        <div className="h-full flex flex-col">
          {/* Tabs */}
          <div className={cn(
            'flex items-center overflow-x-auto border-b',
            isLight ? 'bg-gray-50/50 border-gray-200' : 'bg-white/[0.02] border-white/5'
          )}>
            {openSessions.map((session) => {
              const tab = session.filePath;
              const isActive = activeFilePath === tab;
              const dirty = session.isDirty;
              return (
              <button
                key={tab}
                onClick={() => workspaceService.setActiveFile(tab)}
                className={cn(
                  'flex items-center gap-2 px-4 h-9 text-xs border-r transition-colors whitespace-nowrap',
                  isLight ? 'border-gray-200' : 'border-white/5',
                  isActive
                    ? isLight ? 'bg-white text-gray-900' : 'bg-white/5 text-white'
                    : isLight ? 'text-gray-400 hover:text-gray-600' : 'text-white/40 hover:text-white/60'
                )}
              >
                <span className="font-mono">{basename(tab)}{dirty ? '*' : ''}</span>
                <X
                  className="w-3 h-3 opacity-50 hover:opacity-100"
                  onClick={(e) => { e.stopPropagation(); workspaceService.closeFile(tab); }}
                />
              </button>
            )})}
          </div>

          {/* Editor */}
          <div className="flex-1">
            {activeFilePath ? (
              <Editor
                height="100%"
                language={editorLanguage}
                value={editorValue}
                theme={isLight ? 'light' : 'vs-dark'}
                onChange={(value) => {
                  if (!activeFilePath) return;
                  workspaceService.updateFileContent(activeFilePath, value ?? '');
                }}
                options={{
                  fontFamily: "'JetBrains Mono', monospace",
                  fontSize: 13,
                  lineHeight: 22,
                  minimap: { enabled: true, scale: 1 },
                  scrollBeyondLastLine: false,
                  padding: { top: 16 },
                  renderLineHighlight: 'line',
                  cursorBlinking: 'smooth',
                  smoothScrolling: false,
                }}
              />
            ) : (
              <div className={cn('h-full grid place-items-center', isLight ? 'text-gray-400' : 'text-white/35')}>
                Open a file from the Explorer to start editing.
              </div>
            )}
          </div>
        </div>
      </ResizablePanel>

      <ResizableHandle className={cn(
        'data-[panel-group-direction=vertical]:h-px',
        isLight ? 'bg-gray-200' : 'bg-white/5'
      )} />

      <ResizablePanel defaultSize={30} minSize={10}>
        <div className={cn('h-full flex flex-col', isLight ? 'bg-gray-50/50' : 'bg-black/20')}>
          {/* Bottom tabs */}
          <div className={cn('flex items-center px-2 border-b', isLight ? 'border-gray-200' : 'border-white/5')}>
            {['terminal', 'output', 'debug'].map((t) => (
              <button
                key={t}
                onClick={() => setBottomTab(t)}
                className={cn(
                  'px-3 h-8 text-[11px] uppercase tracking-wider font-medium transition-colors',
                  bottomTab === t
                    ? isLight ? 'text-gray-900 border-b border-blue-500' : 'text-white border-b border-indigo-500'
                    : isLight ? 'text-gray-400 hover:text-gray-600' : 'text-white/30 hover:text-white/50'
                )}
              >
                {t}
              </button>
            ))}
          </div>
          <div className={cn('flex-1 p-3 font-mono text-xs overflow-auto', isLight ? 'text-gray-500' : 'text-white/50')}>
            {bottomTab === 'terminal' && (
              <div>
                <p className="text-emerald-600">$ npm run dev</p>
                <p className={cn('mt-1', isLight ? 'text-gray-400' : 'text-white/30')}>VITE v5.0.0 ready in 234ms</p>
                <p className={isLight ? 'text-gray-400' : 'text-white/30'}>➜ Local: http://localhost:5173/</p>
                <p className={cn('mt-2 animate-pulse', isLight ? 'text-gray-300' : 'text-white/20')}>█</p>
              </div>
            )}
            {bottomTab === 'output' && (
              <div>
                <p className={isLight ? 'text-gray-400' : 'text-white/30'}>[INFO] Build completed successfully</p>
                <p className={isLight ? 'text-gray-400' : 'text-white/30'}>[INFO] AI analysis: 3 suggestions available</p>
              </div>
            )}
            {bottomTab === 'debug' && (
              <p className={isLight ? 'text-gray-400' : 'text-white/30'}>No active debug session</p>
            )}
          </div>
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
};

export default EditorPanel;
