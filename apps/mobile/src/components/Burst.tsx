import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

const PARTICLES = 8;
const DISTANCE = 30;
const DURATION_MS = 700;

// "messageId emoji" of the super reactions that just landed; each chip plays its burst once.
let bursting = new Set<string>();
const listeners = new Set<() => void>();
const keyOf = (messageId: string, emoji: string) => `${messageId} ${emoji}`;

export function noteBurst(messageId: string, emoji: string) {
  const key = keyOf(messageId, emoji);
  bursting = new Set(bursting).add(key);
  for (const listener of listeners) listener();
  setTimeout(() => {
    bursting = new Set([...bursting].filter((k) => k !== key));
    for (const listener of listeners) listener();
  }, DURATION_MS);
}

function useBursting(messageId: string, emoji: string) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => bursting.has(keyOf(messageId, emoji)),
  );
}

function Particles({ face }: { face: ReactNode }) {
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(progress, { toValue: 1, duration: DURATION_MS, useNativeDriver: true }).start();
  }, [progress]);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {Array.from({ length: PARTICLES }, (_, i) => {
        const angle = (i / PARTICLES) * Math.PI * 2;
        return (
          <Animated.View
            key={i}
            style={[
              styles.particle,
              {
                opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
                transform: [
                  { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [0, Math.cos(angle) * DISTANCE] }) },
                  { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [0, Math.sin(angle) * DISTANCE] }) },
                  { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1.1] }) },
                ],
              },
            ]}
          >
            {face}
          </Animated.View>
        );
      })}
    </View>
  );
}

// Copies of the emoji fly out of a super reaction chip when one is added; skipped with reduced motion.
export function Burst({ messageId, emoji, face }: { messageId: string; emoji: string; face: ReactNode }) {
  const active = useBursting(messageId, emoji);
  const reduced = useReducedMotion();
  return active && !reduced ? <Particles face={face} /> : null;
}

const styles = StyleSheet.create({
  particle: { position: 'absolute', left: '50%', top: '50%', marginLeft: -9, marginTop: -9 },
});
