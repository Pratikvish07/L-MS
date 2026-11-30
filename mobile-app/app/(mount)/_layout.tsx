import { Redirect, Stack } from 'expo-router';

import { LoadingView } from '@/components/common/LoadingView';
import { colors } from '@/constants/theme';
import { MountProvider } from '@/context/MountContext';
import { useAuth } from '@/hooks/useAuth';
import { useScreenAwake } from '@/hooks/useScreenAwake';

export default function MountLayout() {
  const { status, user } = useAuth();
  // The classroom phone is mounted out of reach: never let it lock, or it stops receiving the
  // teacher's commands (Android pauses a locked app and blocks the camera).
  useScreenAwake();

  if (status === 'loading') return <LoadingView dark />;
  if (status !== 'signedIn' || user?.role !== 'mount') return <Redirect href="/" />;

  return (
    <MountProvider>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.dark } }} />
    </MountProvider>
  );
}
