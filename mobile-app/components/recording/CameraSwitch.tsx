import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, radius } from '@/constants/theme';
import { sendCommand } from '@/services/pairing.service';
import type { AppUser } from '@/types/auth.types';
import type { Pairing } from '@/types/pairing.types';

const BUSY = ['recording', 'paused', 'saving'];

/**
 * Switch the classroom phone between front and rear camera from the teacher's phone.
 * The classroom phone is mounted out of reach, so its own Flip button cannot be used.
 */
export function CameraSwitch({ faculty, pairing, online }: { faculty: AppUser; pairing: Pairing | null; online: boolean }) {
  const [sentId, setSentId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!pairing) return null;

  const status = pairing.mountStatus;
  const camera = status?.camera;
  const recording = BUSY.includes(String(status?.state ?? ''));
  const acked = sentId !== null && status?.ackCommandId === sentId;
  const waiting = sentId !== null && !acked;
  const rejected = acked && status?.ackResult === 'rejected' ? status.ackMessage : null;

  const flip = async () => {
    setError(null);
    try {
      const command = await sendCommand(faculty, pairing.mountUid, 'flip_camera', '');
      setSentId(command.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reach the classroom phone.');
    }
  };

  const disabled = !online || recording || waiting;
  const note = error ?? rejected
    ?? (!online ? 'Classroom phone is offline.' : recording ? 'Stop the recording to switch camera.' : waiting ? 'Switching…' : null);

  return (
    <View style={styles.card}>
      <Ionicons name="camera-reverse-outline" size={22} color={colors.primary} />
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>Classroom phone camera</Text>
        <Text style={styles.sub}>{camera === 'back' ? 'Rear camera' : camera === 'front' ? 'Front camera' : 'Unknown'}</Text>
        {note && <Text style={[styles.sub, (error || rejected) && { color: colors.red }]}>{note}</Text>}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Switch classroom phone camera"
        disabled={disabled}
        onPress={() => void flip()}
        style={({ pressed }) => [styles.button, disabled && { opacity: 0.45 }, pressed && { opacity: 0.8 }]}
      >
        <Text style={styles.buttonText}>Switch</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  title: { fontSize: 14, fontWeight: '700', color: colors.text },
  sub: { fontSize: 13, color: colors.textMuted, marginTop: 2 },
  button: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: radius.md, backgroundColor: colors.primary },
  buttonText: { color: '#fff', fontWeight: '700', fontSize: 14 },
});
