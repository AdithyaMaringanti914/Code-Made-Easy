import { useAppStore, type Role } from '@/store/useAppStore';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Bell, Search, ChevronDown, LogOut, Sun, Moon } from 'lucide-react';
import { Input } from '@/components/ui/input';

const roleColors: Record<Role, string> = {
  developer: 'from-indigo-500 to-blue-500',
  tester: 'from-emerald-500 to-teal-500',
  deployer: 'from-orange-500 to-amber-500',
  beginner: 'from-pink-500 to-rose-500',
};

const CommandBar = () => {
  const { activeRole, setRole, userProfile, logout, theme, toggleTheme } = useAppStore();
  const isLight = theme === 'light';

  return (
    <div className={`h-12 flex items-center justify-between px-4 border-b backdrop-blur-xl ${
      isLight
        ? 'border-gray-200 bg-white/80'
        : 'border-white/5 bg-white/[0.02]'
    }`}>
      {/* Left */}
      <div className="flex items-center gap-3">
        <Select defaultValue="ai-ide-project">
          <SelectTrigger className={`w-[180px] h-8 text-xs ${
            isLight
              ? 'bg-gray-50 border-gray-200 text-gray-700'
              : 'bg-white/5 border-white/10 text-white/80'
          }`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={isLight ? 'bg-white border-gray-200' : 'bg-[#151525] border-white/10'}>
            <SelectItem value="ai-ide-project" className={`text-xs ${isLight ? 'text-gray-700' : 'text-white/80'}`}>AI IDE Project</SelectItem>
            <SelectItem value="web-app" className={`text-xs ${isLight ? 'text-gray-700' : 'text-white/80'}`}>Web Application</SelectItem>
          </SelectContent>
        </Select>

        <Select value={activeRole} onValueChange={(v) => setRole(v as Role)}>
          <SelectTrigger className={`w-[140px] h-8 bg-gradient-to-r ${roleColors[activeRole]} border-0 text-white text-xs font-medium`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={isLight ? 'bg-white border-gray-200' : 'bg-[#151525] border-white/10'}>
            <SelectItem value="developer" className={`text-xs ${isLight ? 'text-gray-700' : 'text-white/80'}`}>Developer</SelectItem>
            <SelectItem value="tester" className={`text-xs ${isLight ? 'text-gray-700' : 'text-white/80'}`}>Tester</SelectItem>
            <SelectItem value="deployer" className={`text-xs ${isLight ? 'text-gray-700' : 'text-white/80'}`}>Deployer</SelectItem>
            <SelectItem value="beginner" className={`text-xs ${isLight ? 'text-gray-700' : 'text-white/80'}`}>Beginner</SelectItem>
          </SelectContent>
        </Select>

        <Badge className="bg-purple-500/20 text-purple-300 border-purple-500/30 text-[10px] font-mono">
          GPT-5.2
        </Badge>
      </div>

      {/* Center search */}
      <div className="flex-1 max-w-md mx-4">
        <div className="relative">
          <Search className={`absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ${isLight ? 'text-gray-400' : 'text-white/30'}`} />
          <Input
            placeholder="Search commands... (Ctrl+K)"
            className={`h-8 pl-9 text-xs ${
              isLight
                ? 'bg-gray-50 border-gray-200 text-gray-700 placeholder:text-gray-400 focus-visible:ring-blue-500/30'
                : 'bg-white/5 border-white/10 text-white/70 placeholder:text-white/20 focus-visible:ring-indigo-500/30'
            }`}
          />
        </div>
      </div>

      {/* Right */}
      <div className="flex items-center gap-2">
        <button
          onClick={toggleTheme}
          className={`p-2 rounded-lg transition-colors ${
            isLight
              ? 'text-gray-400 hover:text-gray-600 hover:bg-gray-100'
              : 'text-white/40 hover:text-white/70 hover:bg-white/5'
          }`}
        >
          {isLight ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
        </button>

        <button className={`p-2 rounded-lg transition-colors ${
          isLight
            ? 'text-gray-400 hover:text-gray-600 hover:bg-gray-100'
            : 'text-white/40 hover:text-white/70 hover:bg-white/5'
        }`}>
          <Bell className="w-4 h-4" />
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger className={`flex items-center gap-2 px-2 py-1 rounded-lg transition-colors ${
            isLight ? 'hover:bg-gray-100' : 'hover:bg-white/5'
          }`}>
            <Avatar className="w-7 h-7">
              <AvatarFallback className="bg-gradient-to-br from-indigo-500 to-purple-600 text-white text-xs">
                {userProfile?.name?.[0]?.toUpperCase() || 'U'}
              </AvatarFallback>
            </Avatar>
            <ChevronDown className={`w-3 h-3 ${isLight ? 'text-gray-400' : 'text-white/40'}`} />
          </DropdownMenuTrigger>
          <DropdownMenuContent className={isLight ? 'bg-white border-gray-200' : 'bg-[#151525] border-white/10'}>
            <DropdownMenuItem className={`text-xs ${isLight ? 'text-gray-500' : 'text-white/60'}`}>{userProfile?.email}</DropdownMenuItem>
            <DropdownMenuItem onClick={logout} className="text-red-400 text-xs">
              <LogOut className="w-3 h-3 mr-2" /> Sign Out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
};

export default CommandBar;
