import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";

interface AntigravityInnerProps {
  count?: number;
  magnetRadius?: number;
  ringRadius?: number;
  waveSpeed?: number;
  waveAmplitude?: number;
  particleSize?: number;
  lerpSpeed?: number;
  color?: string;
  particleVariance?: number;
  rotationSpeed?: number;
  depthFactor?: number;
  pulseSpeed?: number;
  particleShape?: "capsule" | "sphere" | "box" | "tetrahedron";
  fieldStrength?: number;
}

const AntigravityInner = ({
  count = 300,
  magnetRadius = 10,
  ringRadius = 10,
  waveSpeed = 0.4,
  waveAmplitude = 1,
  particleSize = 2,
  lerpSpeed = 0.1,
  color = "#1c7694ff",
  particleVariance = 1,
  rotationSpeed = 0,
  depthFactor = 1,
  pulseSpeed = 3,
  particleShape = "capsule",
  fieldStrength = 10,
}: AntigravityInnerProps) => {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const { viewport } = useThree();
  const dummy = useMemo(() => new THREE.Object3D(), []);

  // Generate particles
  const particles = useMemo(() => {
    const temp = [];
    const width = viewport.width || 100;
    const height = viewport.height || 100;

    for (let i = 0; i < count; i++) {
      const t = Math.random() * 100;
      const speed = 0.01 + Math.random() / 200;

      const x = (Math.random() - 0.5) * width;
      const y = (Math.random() - 0.5) * height;
      const z = (Math.random() - 0.5) * 20;

      const randomRadiusOffset = (Math.random() - 0.5) * 2;
      const baseAngle = Math.random() * Math.PI * 2;

      temp.push({
        t,
        speed,
        mx: x,
        my: y,
        mz: z,
        cx: x,
        cy: y,
        cz: z,
        randomRadiusOffset,
        baseAngle,
      });
    }

    return temp;
  }, [count, viewport.width, viewport.height]);

  useFrame((state) => {
    const mesh = meshRef.current;
    if (!mesh) return;

    const { viewport: v, pointer: m } = state;

    // Direct mouse tracking
    const targetX = (m.x * v.width) / 2;
    const targetY = (m.y * v.height) / 2;

    const globalRotation =
      state.clock.getElapsedTime() * rotationSpeed;

    particles.forEach((particle, i) => {
      const t = (particle.t += particle.speed / 2);

      const projectionFactor = 1 - particle.cz / 50;

      const projectedTargetX = targetX * projectionFactor;
      const projectedTargetY = targetY * projectionFactor;

      const angle =
        particle.baseAngle + globalRotation + t * waveSpeed;

      const wave =
        Math.sin(t * pulseSpeed + particle.baseAngle) *
        (0.5 * waveAmplitude);

      const deviation =
        particle.randomRadiusOffset * (5 / (fieldStrength + 0.1));

      const currentRingRadius = ringRadius + wave + deviation;

      const targetPosX =
        projectedTargetX +
        currentRingRadius * Math.cos(angle);

      const targetPosY =
        projectedTargetY +
        currentRingRadius * Math.sin(angle);

      const targetPosZ =
        particle.mz * depthFactor +
        Math.sin(t) * (waveAmplitude * depthFactor);

      // Smooth interpolation
      particle.cx +=
        (targetPosX - particle.cx) * lerpSpeed;
      particle.cy +=
        (targetPosY - particle.cy) * lerpSpeed;
      particle.cz +=
        (targetPosZ - particle.cz) * lerpSpeed;

      dummy.position.set(
        particle.cx,
        particle.cy,
        particle.cz
      );

      dummy.lookAt(
        projectedTargetX,
        projectedTargetY,
        particle.cz
      );

      dummy.rotateX(Math.PI / 2);

      // Pulse scale near ring
      const currentDist = Math.sqrt(
        Math.pow(particle.cx - projectedTargetX, 2) +
          Math.pow(particle.cy - projectedTargetY, 2)
      );

      const distFromRing = Math.abs(
        currentDist - ringRadius
      );

      let scaleFactor = 1 - distFromRing / 10;
      scaleFactor = Math.max(0, Math.min(1, scaleFactor));

      const finalScale =
        scaleFactor *
        (0.8 +
          Math.sin(t * pulseSpeed) *
            0.2 *
            particleVariance) *
        particleSize;

      dummy.scale.set(
        finalScale,
        finalScale,
        finalScale
      );

      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });

    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, count]}
    >
      {particleShape === "capsule" && (
        <capsuleGeometry args={[0.1, 0.4, 4, 8]} />
      )}

      {particleShape === "sphere" && (
        <sphereGeometry args={[0.2, 16, 16]} />
      )}

      {particleShape === "box" && (
        <boxGeometry args={[0.3, 0.3, 0.3]} />
      )}

      {particleShape === "tetrahedron" && (
        <tetrahedronGeometry args={[0.3]} />
      )}

      <meshBasicMaterial color={color} />
    </instancedMesh>
  );
};

type AntigravityProps = AntigravityInnerProps;

const Antigravity = (props: AntigravityProps) => {
  return (
    <Canvas camera={{ position: [0, 0, 50], fov: 35 }}>
      <AntigravityInner {...props} />
    </Canvas>
  );
};

export default Antigravity;
