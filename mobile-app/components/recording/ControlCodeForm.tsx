import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { AppButton } from '@/components/common/AppButton';
import { ErrorBanner } from '@/components/common/ErrorBanner';
import { colors, radius } from '@/constants/theme';
import { claimClassroomQr, claimPairingCode, isRegisteredFaculty, NOT_REGISTERED_MESSAGE, parseClassroomQr } from '@/services/pairing.service';
import type { AppUser } from '@/types/auth.types';
import type { Pairing } from '@/types/pairing.types';
import { isValidPairingCode } from '@/utils/validation';

interface ControlCodeFormProps { faculty: AppUser; title?: string; onClaimed?: (pairing: Pairing) => void; }

/**
 * Faculty connects by scanning the classroom's printed QR (for phones mounted out of reach) or the
 * QR on the classroom phone itself. Only registered faculty (Role Master role + Instructor ID) can.
 */
export function ControlCodeForm({ faculty, title = 'Connect recorder', onClaimed }: ControlCodeFormProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const registered = isRegisteredFaculty(faculty);
  const submit = async (data: string) => {
    const classroom = parseClassroomQr(data);
    const code = classroom ? '' : data.match(/(?:code=)?(\d{6})/)?.[1] ?? data.trim();
    if (!classroom && !isValidPairingCode(code)) { setError('This is not a classroom QR or a classroom phone QR.'); return; }
    setBusy(true); setError(null); setSuccess(null);
    try {
      const pairing = classroom ? await claimClassroomQr(faculty, classroom.classroomId, classroom.key) : await claimPairingCode(faculty, code);
      setSuccess(`You now control ${pairing.deviceName}.`); onClaimed?.(pairing);
    }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not connect.'); }
    finally { setBusy(false); }
  };
  const openScanner = async () => {
    if (!registered) { setError(NOT_REGISTERED_MESSAGE); return; }
    if (!permission?.granted) { const result = await requestPermission(); if (!result.granted) { setError('Camera permission is required to scan the Mount Phone QR code.'); return; } }
    setError(null); setScannerOpen(true);
  };
  const onScanned = (data: string) => { if (busy) return; setScannerOpen(false); void submit(data); };
  return <View style={styles.card}>
    <View style={styles.header}><Ionicons name="qr-code-outline" size={22} color={colors.primary} /><Text style={styles.title}>{title}</Text></View>
    <Text style={styles.help}>Scan the classroom QR printed near your desk. You can also scan the QR on the classroom phone screen if you can reach it.</Text>
    {error && <ErrorBanner message={error} />}
    {success && <View style={styles.success}><Ionicons name="checkmark-circle" size={18} color={colors.green} /><Text style={styles.successText}>{success}</Text></View>}
    <AppButton title="Scan classroom QR" icon="qr-code-outline" onPress={() => void openScanner()} loading={busy} disabled={busy || !registered} />
    {!registered && <Text style={styles.help}>{NOT_REGISTERED_MESSAGE}</Text>}
    <Modal visible={scannerOpen} animationType="slide" onRequestClose={() => setScannerOpen(false)}><View style={styles.scanner}><CameraView style={StyleSheet.absoluteFill} barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => onScanned(data)} /><View style={styles.scannerOverlay}><Text style={styles.scannerTitle}>Scan the classroom QR</Text><Pressable style={styles.closeScanner} onPress={() => setScannerOpen(false)}><Text style={styles.closeText}>Cancel</Text></Pressable></View></View></Modal>
  </View>;
}

const styles = StyleSheet.create({ card: { padding: 16, gap: 12, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }, header: { flexDirection: 'row', alignItems: 'center', gap: 10 }, title: { fontSize: 16, fontWeight: '700', color: colors.text }, help: { fontSize: 13, color: colors.textMuted, lineHeight: 19 }, success: { flexDirection: 'row', alignItems: 'center', gap: 8 }, successText: { fontSize: 14, color: colors.green, fontWeight: '600' }, scanner: { flex: 1, backgroundColor: '#000' }, scannerOverlay: { flex: 1, alignItems: 'center', justifyContent: 'space-between', padding: 50 }, scannerTitle: { color: '#fff', fontSize: 18, fontWeight: '700', textAlign: 'center' }, closeScanner: { backgroundColor: '#fff', paddingHorizontal: 24, paddingVertical: 12, borderRadius: 24 }, closeText: { color: colors.text, fontWeight: '700' } });
