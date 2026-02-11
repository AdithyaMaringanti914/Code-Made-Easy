import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useAppStore } from '@/store/useAppStore';
import LoginCard from '@/components/LoginCard';
import Antigravity from '@/animations/Antigravity';

const LoginPage = () => {
  const { isAuthenticated, animationEnabled, theme, workspaceActive } = useAppStore();
  const navigate = useNavigate();
  const isLight = theme === 'light';

  useEffect(() => {
    if (isAuthenticated) {
      const timeout = setTimeout(() => navigate('/workspace'), 600);
      return () => clearTimeout(timeout);
    }
  }, [isAuthenticated, navigate]);

  return (
    <div className={`relative min-h-screen overflow-hidden ${isLight ? 'bg-white' : 'bg-[#07060e]'}`}>
      {/* Particle background */}
      <AnimatePresence>
        {animationEnabled && !isAuthenticated && !workspaceActive && (
          <motion.div
            className="absolute inset-0 z-0"
            exit={{ opacity: 0 }}
            transition={{ duration: 0.8 }}
          >
            <Antigravity
              count={300}
              magnetRadius={6}
              ringRadius={7}
              waveSpeed={0.4}
              waveAmplitude={1}
              particleSize={1.5}
              lerpSpeed={0.05}
              color={isLight ? '#3B82F6' : '#5227FF'}
              autoAnimate
              particleVariance={1}
              rotationSpeed={0}
              depthFactor={1}
              pulseSpeed={3}
              particleShape="capsule"
              fieldStrength={10}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Gradient overlay */}
      <div className={`absolute inset-0 z-[1] pointer-events-none ${
        isLight
          ? 'bg-gradient-to-b from-transparent via-white/40 to-white/70'
          : 'bg-gradient-to-b from-transparent via-[#07060e]/50 to-[#07060e]/80'
      }`} />

      {/* Login card */}
      <div className="relative z-10 flex items-center justify-center min-h-screen px-4">
        <AnimatePresence>
          {!isAuthenticated && <LoginCard />}
        </AnimatePresence>
      </div>
    </div>
  );
};

export default LoginPage;
