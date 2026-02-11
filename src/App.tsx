import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HashRouter, Routes, Route, Navigate } from "react-router-dom";
import { useEffect } from "react";
import { useAppStore } from "@/store/useAppStore";
import LoginPage from "./pages/LoginPage";
import WorkspacePage from "./pages/WorkspacePage";
import TitleBar from "@/components/TitleBar";

const queryClient = new QueryClient();

const ThemeSync = ({ children }: { children: React.ReactNode }) => {
  const theme = useAppStore((s) => s.theme);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  return <>{children}</>;
};

const App = () => {
  const initializeAuth = useAppStore((s) => s.initializeAuth);
  const setOffline = useAppStore((s) => s.setOffline);
  const setAuthStatus = useAppStore((s) => s.setAuthStatus);

  useEffect(() => {
    void initializeAuth();
  }, [initializeAuth]);

  useEffect(() => {
    const updateStatus = () => setOffline(!navigator.onLine);
    updateStatus();
    window.addEventListener('online', updateStatus);
    window.addEventListener('offline', updateStatus);
    return () => {
      window.removeEventListener('online', updateStatus);
      window.removeEventListener('offline', updateStatus);
    };
  }, [setOffline]);

  useEffect(() => {
    const unsubscribe = window.ideAPI?.onAuthStatus?.((status) => {
      setAuthStatus(status);
    });
    return () => {
      unsubscribe?.();
    };
  }, [setAuthStatus]);

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ThemeSync>
          <TitleBar />
          <Toaster />
          <Sonner />
          <HashRouter>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/workspace" element={<WorkspacePage />} />
              <Route path="/" element={<Navigate to="/login" replace />} />
              <Route path="*" element={<Navigate to="/login" replace />} />
            </Routes>
          </HashRouter>
        </ThemeSync>
      </TooltipProvider>
    </QueryClientProvider>
  );
};

export default App;
