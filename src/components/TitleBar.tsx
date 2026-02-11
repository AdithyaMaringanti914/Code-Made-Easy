import { useEffect, useMemo, useState } from "react";
import { Minus, Square, X } from "lucide-react";
import { useAppStore } from "@/store/useAppStore";
import { cn } from "@/lib/utils";

const TitleBar = () => {
  const { theme, projectRoot } = useAppStore();
  const isLight = theme === "light";
  const [maximized, setMaximized] = useState(false);

  const isDesktop = typeof window !== "undefined" && Boolean(window.ideAPI);

  const projectLabel = useMemo(() => {
    if (!projectRoot) return "No folder opened";
    const normalized = projectRoot.replace(/\\/g, "/");
    return normalized.split("/").pop() || projectRoot;
  }, [projectRoot]);

  useEffect(() => {
    if (!isDesktop) return;
    let unsubscribe = () => {};
    window.ideAPI
      ?.isMaximized()
      .then((res) => setMaximized(Boolean(res?.maximized)))
      .catch(() => {});
    unsubscribe = window.ideAPI?.onWindowState((s) => setMaximized(Boolean(s?.maximized))) ?? (() => {});
    return () => unsubscribe();
  }, [isDesktop]);

  if (!isDesktop) return null;

  return (
    <div
      className={cn(
        "h-9 flex items-center justify-between px-3 select-none border-b",
        isLight ? "bg-white/70 border-gray-200" : "bg-[#0b0a13] border-white/5",
      )}
      style={{ WebkitAppRegion: "drag" }}
    >
      <div className="flex items-center gap-2 min-w-0">
        <div
          className={cn(
            "w-2.5 h-2.5 rounded-full",
            isLight ? "bg-indigo-500" : "bg-indigo-400",
          )}
        />
        <div className={cn("text-[12px] font-medium truncate", isLight ? "text-gray-700" : "text-white/80")}>
          AI Multi-Role Intelligent IDE Desktop
        </div>
        <div className={cn("text-[11px] truncate", isLight ? "text-gray-400" : "text-white/35")}>
          {projectLabel}
        </div>
      </div>

      <div className="flex items-center gap-1" style={{ WebkitAppRegion: "no-drag" }}>
        <button
          onClick={() => window.ideAPI?.minimizeWindow()}
          className={cn(
            "w-10 h-7 rounded-md grid place-items-center transition-colors",
            isLight ? "hover:bg-gray-100 text-gray-600" : "hover:bg-white/5 text-white/70",
          )}
          aria-label="Minimize"
          type="button"
        >
          <Minus className="w-4 h-4" />
        </button>

        <button
          onClick={async () => {
            const res = await window.ideAPI?.toggleMaximizeWindow();
            if (typeof res?.maximized === "boolean") setMaximized(res.maximized);
          }}
          className={cn(
            "w-10 h-7 rounded-md grid place-items-center transition-colors",
            isLight ? "hover:bg-gray-100 text-gray-600" : "hover:bg-white/5 text-white/70",
          )}
          aria-label={maximized ? "Restore" : "Maximize"}
          type="button"
        >
          <Square className={cn("w-3.5 h-3.5", maximized ? "opacity-90" : "opacity-80")} />
        </button>

        <button
          onClick={() => window.ideAPI?.closeWindow()}
          className={cn(
            "w-10 h-7 rounded-md grid place-items-center transition-colors",
            isLight ? "hover:bg-red-50 text-gray-600 hover:text-red-600" : "hover:bg-red-500/15 text-white/70 hover:text-red-300",
          )}
          aria-label="Close"
          type="button"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

export default TitleBar;

