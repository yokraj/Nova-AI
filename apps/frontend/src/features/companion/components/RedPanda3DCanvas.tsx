import React, { useEffect, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { ContactShadows, useAnimations, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import {
  CompanionActivityState,
  RedPandaClipName,
} from '../stores/useCompanionStore';

interface RedPandaModelProps {
  activeClip: RedPandaClipName;
  activityState: CompanionActivityState;
  voiceLevel: number;
  reducedMotion: boolean;
  onClick?: () => void;
}

const MODEL_URL = './models/red_panda.glb';

const RedPandaModel: React.FC<RedPandaModelProps> = ({
  activeClip,
  activityState,
  voiceLevel,
  reducedMotion,
  onClick,
}) => {
  const groupRef = useRef<THREE.Group>(null);
  const { scene, animations } = useGLTF(MODEL_URL);
  const { actions } = useAnimations(animations, groupRef);
  const prevPrimaryRef = useRef<RedPandaClipName | null>(null);

  // Upgrade fur materials with soft velvet sheen and eyes with glossy clearcoat
  useEffect(() => {
    scene.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mesh = obj as THREE.Mesh;
      const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
      if (!mat || !mat.name) return;

      if (mat.name === 'FurRusset' || mat.name === 'FurCream' || mat.name === 'FurDark') {
        const physical = new THREE.MeshPhysicalMaterial({
          name: mat.name,
          color: mat.color.clone(),
          map: mat.map,
          normalMap: mat.normalMap,
          normalScale: mat.normalScale ? mat.normalScale.clone() : new THREE.Vector2(0.5, 0.5),
          roughness: mat.roughness,
          metalness: 0.0,
          vertexColors: mat.vertexColors,
          sheen: mat.name === 'FurDark' ? 0.38 : 0.68,
          sheenRoughness: 0.72,
          sheenColor: new THREE.Color(mat.name === 'FurCream' ? '#fff7ed' : '#ffcfad'),
        });
        mat.dispose();
        mesh.material = physical;
      } else if (mat.name === 'EyeGloss') {
        const physical = new THREE.MeshPhysicalMaterial({
          name: mat.name,
          color: mat.color.clone(),
          map: mat.map,
          roughness: 0.05,
          metalness: 0.05,
          clearcoat: 1.0,
          clearcoatRoughness: 0.03,
        });
        mat.dispose();
        mesh.material = physical;
      }
    });
  }, [scene]);

  // Subtle ambient blink + tail sway base layers
  useEffect(() => {
    if (reducedMotion) return;
    const blink = actions['blinking'];
    const tail = actions['tail_movement'];
    blink?.reset().setEffectiveWeight(0.85).play();
    tail?.reset().setEffectiveWeight(0.65).play();
    return () => {
      blink?.stop();
      tail?.stop();
    };
  }, [actions, reducedMotion]);

  // Smooth cross-fade for primary character animation clip
  useEffect(() => {
    if (reducedMotion) {
      Object.values(actions).forEach((a) => a?.stop());
      return;
    }

    const nextAction = actions[activeClip] || actions['idle_breathing'];
    const prevName = prevPrimaryRef.current;
    const prevAction = prevName ? actions[prevName] : null;

    if (prevAction && prevAction !== nextAction) {
      prevAction.fadeOut(0.25);
    }
    if (nextAction) {
      const isOneShot =
        activeClip === 'happy_jumping' ||
        activeClip === 'celebration' ||
        activeClip === 'return_to_idle';
      nextAction.reset();
      nextAction.setLoop(isOneShot ? THREE.LoopOnce : THREE.LoopRepeat, isOneShot ? 1 : Infinity);
      nextAction.clampWhenFinished = isOneShot;
      nextAction.fadeIn(0.25).play();
    }
    prevPrimaryRef.current = activeClip;
  }, [actions, activeClip, reducedMotion]);

  // Gentle interactive pointer look + speaking jaw reactivity
  useFrame((state) => {
    if (!groupRef.current || reducedMotion) return;
    const targetRotY = THREE.MathUtils.clamp(state.pointer.x * 0.25, -0.3, 0.3);
    groupRef.current.rotation.y = THREE.MathUtils.lerp(
      groupRef.current.rotation.y,
      targetRotY,
      0.06
    );
    if (activityState === 'speaking') {
      const bob = Math.sin(state.clock.elapsedTime * 10) * (0.015 + voiceLevel * 0.03);
      groupRef.current.position.y = -0.58 + bob;
    } else {
      groupRef.current.position.y = THREE.MathUtils.lerp(groupRef.current.position.y, -0.58, 0.1);
    }
  });

  // Dispose GPU geometries/materials when unmounted
  useEffect(() => {
    return () => {
      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.geometry?.dispose();
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach((m) => m.dispose());
          } else {
            mesh.material?.dispose();
          }
        }
      });
    };
  }, [scene]);

  return (
    <group
      ref={groupRef}
      position={[0, -0.58, 0]}
      scale={1.15}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
    >
      <primitive object={scene} />
    </group>
  );
};

interface RedPanda3DCanvasProps {
  activeClip: RedPandaClipName;
  activityState: CompanionActivityState;
  voiceLevel: number;
  reducedMotion: boolean;
  compact?: boolean;
  onClick?: () => void;
  onContextLost?: () => void;
}

export const RedPanda3DCanvas: React.FC<RedPanda3DCanvasProps> = ({
  activeClip,
  activityState,
  voiceLevel,
  reducedMotion,
  compact = false,
  onClick,
  onContextLost,
}) => {
  const accentColor =
    activityState === 'approval_required'
      ? '#f59e0b'
      : activityState === 'error'
        ? '#ef4444'
        : activityState === 'listening' || activityState === 'speaking'
          ? '#22d3ee'
          : activityState === 'celebration'
            ? '#10b981'
            : '#f97316';

  return (
    <Canvas
      dpr={[1, 1.5]}
      frameloop={reducedMotion ? 'demand' : 'always'}
      camera={{ position: [0, 0.28, compact ? 2.95 : 2.75], fov: 36 }}
      gl={{
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.12,
      }}
      onCreated={({ gl }) => {
        gl.domElement.addEventListener('webglcontextlost', (e) => {
          e.preventDefault();
          onContextLost?.();
        });
      }}
      className="w-full h-full cursor-pointer"
    >
      <hemisphereLight args={['#fff7ed', '#1c120d', 0.85]} />
      <directionalLight position={[2.4, 3.8, 3.2]} intensity={1.85} color="#fff5eb" />
      <directionalLight position={[-2.8, 2.2, -2.5]} intensity={1.15} color={accentColor} />
      <pointLight position={[0, 0.9, 2.4]} intensity={0.55} color="#ffedd5" />

      <RedPandaModel
        activeClip={activeClip}
        activityState={activityState}
        voiceLevel={voiceLevel}
        reducedMotion={reducedMotion}
        onClick={onClick}
      />

      <ContactShadows
        position={[0, -0.58, 0]}
        opacity={0.45}
        scale={3}
        blur={2.2}
        far={2}
      />
    </Canvas>
  );
};

useGLTF.preload(MODEL_URL);

export default RedPanda3DCanvas;
