import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppStore } from '@/store/useAppStore';
import CommandBar from '@/components/CommandBar';
import Sidebar from '@/components/Sidebar';
import EditorPanel from '@/components/EditorPanel';
import AssistantPanel from '@/components/AssistantPanel';
import StatusBar from '@/components/StatusBar';

const WorkspacePage = () => {
  const { isAuthenticated, setWorkspaceActive } = useAppStore();
  const navigate = useNavigate();

  useEffect(() => {
    if (!isAuthenticated) navigate('/login');
  }, [isAuthenticated, navigate]);

  useEffect(() => {
    setWorkspaceActive(true);
    return () => setWorkspaceActive(false);
  }, [setWorkspaceActive]);

  if (!isAuthenticated) return null;

  return (
    <div className="h-screen flex flex-col bg-background text-foreground overflow-hidden">
      <CommandBar />
      <div className="flex-1 flex overflow-hidden">
        <Sidebar />
        <div className="flex-1 overflow-hidden">
          <EditorPanel />
        </div>
        <AssistantPanel />
      </div>
      <StatusBar />
    </div>
  );
};

export default WorkspacePage;
