import { useState } from 'react';
import { motion } from 'framer-motion';
import { useAppStore } from '@/store/useAppStore';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Code2, Github, Chrome, Sun, Moon } from 'lucide-react';
import { toast } from '@/hooks/use-toast';

const LoginCard = () => {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const { loginWithProvider, loginWithCredentials, signUpWithCredentials, animationEnabled, toggleAnimation, theme, toggleTheme } = useAppStore();
  const isLight = theme === 'light';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) return;
    if (mode === 'signup' && !name) return;
    setIsLoading(true);
    try {
      if (mode === 'signup') {
        await signUpWithCredentials({ email, password, name });
      } else {
        await loginWithCredentials({ email, password });
      }
    } catch (error) {
      toast({
        title: 'Authentication failed',
        description: error instanceof Error ? error.message : 'Unable to authenticate',
        variant: 'destructive',
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleProvider = async (provider: 'google' | 'github') => {
    setIsLoading(true);
    try {
      await loginWithProvider(provider);
    } catch (error) {
      toast({
        title: 'Authentication failed',
        description: error instanceof Error ? error.message : 'Unable to authenticate',
        variant: 'destructive',
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 30 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -30, scale: 0.95 }}
      transition={{ duration: 0.6, ease: 'easeOut' }}
      className="relative z-10 w-full max-w-md mx-auto"
    >
      <div className={`rounded-2xl border p-8 shadow-2xl backdrop-blur-2xl ${
        isLight
          ? 'border-black/10 bg-white/80 shadow-blue-500/10'
          : 'border-white/10 bg-white/5 shadow-purple-500/10'
      }`}>
        {/* Logo */}
        <div className="flex flex-col items-center mb-8">
          <div className={`w-14 h-14 rounded-xl flex items-center justify-center mb-4 shadow-lg ${
            isLight
              ? 'bg-gradient-to-br from-blue-500 to-blue-600 shadow-blue-500/30'
              : 'bg-gradient-to-br from-indigo-500 to-purple-600 shadow-indigo-500/30'
          }`}>
            <Code2 className="w-7 h-7 text-white" />
          </div>
          <h1 className={`text-2xl font-bold tracking-tight ${isLight ? 'text-gray-900' : 'text-white'}`}>
            {mode === 'signup' ? 'Create account' : 'AI Multi-Role IDE'}
          </h1>
          <p className={`text-sm mt-1 ${isLight ? 'text-gray-500' : 'text-white/50'}`}>
            {mode === 'signup' ? 'Sign up to continue' : 'Intelligent development, reimagined'}
          </p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'signup' && (
            <Input
              type="text"
              placeholder="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={`h-11 ${
                isLight
                  ? 'bg-gray-50 border-gray-200 text-gray-900 placeholder:text-gray-400 focus-visible:ring-blue-500/50'
                  : 'bg-white/5 border-white/10 text-white placeholder:text-white/30 focus-visible:ring-indigo-500/50'
              }`}
            />
          )}
          <Input
            type="email"
            placeholder="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={`h-11 ${
              isLight
                ? 'bg-gray-50 border-gray-200 text-gray-900 placeholder:text-gray-400 focus-visible:ring-blue-500/50'
                : 'bg-white/5 border-white/10 text-white placeholder:text-white/30 focus-visible:ring-indigo-500/50'
            }`}
          />
          <Input
            type="password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={`h-11 ${
              isLight
                ? 'bg-gray-50 border-gray-200 text-gray-900 placeholder:text-gray-400 focus-visible:ring-blue-500/50'
                : 'bg-white/5 border-white/10 text-white placeholder:text-white/30 focus-visible:ring-indigo-500/50'
            }`}
          />
          <Button
            type="submit"
            disabled={isLoading}
            className={`w-full h-11 text-white font-medium shadow-lg border-0 ${
              isLight
                ? 'bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-400 hover:to-blue-500 shadow-blue-500/25'
                : 'bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 shadow-indigo-500/25'
            }`}
          >
            {mode === 'signup' ? 'Create Account' : 'Sign In'}
          </Button>
        </form>

        {/* Divider */}
        <div className="flex items-center gap-3 my-6">
          <div className={`flex-1 h-px ${isLight ? 'bg-gray-200' : 'bg-white/10'}`} />
          <span className={`text-xs uppercase tracking-wider ${isLight ? 'text-gray-400' : 'text-white/30'}`}>or continue with</span>
          <div className={`flex-1 h-px ${isLight ? 'bg-gray-200' : 'bg-white/10'}`} />
        </div>

        {/* Social buttons */}
        <div className="grid grid-cols-2 gap-3">
          <Button
            variant="outline"
            disabled={isLoading}
            onClick={() => handleProvider('google')}
            className={`h-11 ${
              isLight
                ? 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                : 'bg-white/5 border-white/10 text-white/70 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Chrome className="w-4 h-4 mr-2" />
            Google
          </Button>
          <Button
            variant="outline"
            disabled={isLoading}
            onClick={() => handleProvider('github')}
            className={`h-11 ${
              isLight
                ? 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                : 'bg-white/5 border-white/10 text-white/70 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Github className="w-4 h-4 mr-2" />
            GitHub
          </Button>
        </div>

        <div className="text-center">
          <button
            type="button"
            onClick={() => setMode(mode === 'signup' ? 'login' : 'signup')}
            className={`text-xs font-medium ${isLight ? 'text-gray-500 hover:text-gray-700' : 'text-white/50 hover:text-white'}`}
          >
            {mode === 'signup' ? 'Already have an account? Sign in' : 'New here? Create an account'}
          </button>
        </div>

        {/* Toggles */}
        <div className={`flex items-center justify-between mt-6 pt-4 border-t ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <Label className={`text-xs cursor-pointer ${isLight ? 'text-gray-400' : 'text-white/40'}`}>
                Effects
              </Label>
              <Switch
                checked={animationEnabled}
                onCheckedChange={toggleAnimation}
                className={isLight ? 'data-[state=checked]:bg-blue-500' : 'data-[state=checked]:bg-indigo-600'}
              />
            </div>
          </div>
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
        </div>
      </div>
    </motion.div>
  );
};

export default LoginCard;
