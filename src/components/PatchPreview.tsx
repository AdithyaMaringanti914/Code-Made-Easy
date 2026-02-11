import { useState } from 'react';
import { useAppStore } from '@/store/useAppStore';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ChevronDown, ChevronRight, Check, X } from 'lucide-react';
import { cn } from '@/lib/utils';

const PatchPreview = () => {
  const [expanded, setExpanded] = useState(false);
  const { theme } = useAppStore();
  const isLight = theme === 'light';

  return (
    <div className={cn('rounded-lg border overflow-hidden mt-2', isLight ? 'border-gray-200' : 'border-white/10')}>
      <div className={cn('flex items-center justify-between px-3 py-2', isLight ? 'bg-gray-50' : 'bg-white/[0.03]')}>
        <div className="flex items-center gap-2">
          <span className={cn('text-[11px] font-medium', isLight ? 'text-gray-600' : 'text-white/60')}>Suggested Patch</span>
          <Badge className="bg-emerald-500/20 text-emerald-600 border-emerald-500/30 text-[9px]">
            Low Risk
          </Badge>
        </div>
        <button onClick={() => setExpanded(!expanded)} className={isLight ? 'text-gray-400 hover:text-gray-600' : 'text-white/30 hover:text-white/60'}>
          {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </button>
      </div>

      <div className={cn('font-mono text-[11px] leading-5 border-t', isLight ? 'border-gray-200' : 'border-white/5')}>
        <div className={cn('px-3 py-1', isLight ? 'bg-red-50 text-red-600' : 'bg-red-500/5 text-red-300/60')}>
          <span className={isLight ? 'text-red-400 mr-2' : 'text-red-400/40 mr-2'}>-</span>
          const result = analyzeCode(input);
        </div>
        <div className={cn('px-3 py-1', isLight ? 'bg-emerald-50 text-emerald-700' : 'bg-emerald-500/5 text-emerald-300/60')}>
          <span className={isLight ? 'text-emerald-400 mr-2' : 'text-emerald-400/40 mr-2'}>+</span>
          const result = useMemo(() =&gt; analyzeCode(input), [input]);
        </div>
      </div>

      {expanded && (
        <div className={cn('px-3 py-2 border-t text-[11px]', isLight ? 'border-gray-200 text-gray-500' : 'border-white/5 text-white/40')}>
          Wrapping in useMemo prevents re-computation on every render. The dependency array ensures it only recalculates when input changes.
        </div>
      )}

      <div className={cn('flex gap-2 p-2 border-t', isLight ? 'border-gray-200' : 'border-white/5')}>
        <Button size="sm" className="flex-1 h-7 text-[11px] bg-emerald-600/80 hover:bg-emerald-600 text-white border-0">
          <Check className="w-3 h-3 mr-1" /> Apply
        </Button>
        <Button size="sm" variant="outline" className={cn(
          'flex-1 h-7 text-[11px]',
          isLight ? 'bg-gray-50 border-gray-200 text-gray-500 hover:bg-gray-100' : 'bg-white/5 border-white/10 text-white/50 hover:bg-white/10'
        )}>
          <X className="w-3 h-3 mr-1" /> Reject
        </Button>
      </div>
    </div>
  );
};

export default PatchPreview;
