import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { arrayUnion, doc, updateDoc } from 'firebase/firestore';
import { Platform } from 'react-native';

import { firestore } from './firebase';

/**
 * Push notifications (SRS 4.15). The Cloud Functions send to the Expo push tokens saved
 * on users/{uid}.expoPushTokens. Android delivery also needs the FCM key uploaded to EAS
 * (eas credentials → Android → FCM V1); without it this fails quietly and in-app
 * notifications keep working.
 */
Notifications.setNotificationHandler({
  // A wake push for the classroom phone is not shown when the app is already open.
  handleNotification: async (notification) => {
    const wake = notification.request.content.data?.type === 'wake';
    return { shouldShowBanner: !wake, shouldShowList: !wake, shouldPlaySound: false, shouldSetBadge: false };
  },
});

/** Wake pushes from Admin → Recorder Devices (see wakeMountPhones in functions/index.js). */
export function onWakePush(handler: () => void) {
  if (Platform.OS === 'web') return () => undefined;
  const sub = Notifications.addNotificationReceivedListener((notification) => {
    if (notification.request.content.data?.type === 'wake') handler();
  });
  return () => sub.remove();
}

let registeredFor = '';

export async function registerForPush(uid: string) {
  if (Platform.OS === 'web' || registeredFor === uid) return;
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', { name: 'Lecture updates', importance: Notifications.AndroidImportance.DEFAULT });
      // Highest importance so Android turns the screen of a sleeping classroom phone on.
      await Notifications.setNotificationChannelAsync('wake', {
        name: 'Wake classroom recorder', importance: Notifications.AndroidImportance.MAX, bypassDnd: true,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC, vibrationPattern: [0, 250], sound: 'default',
      });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') return;
    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    const { data: token } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    await updateDoc(doc(firestore, 'users', uid), { expoPushTokens: arrayUnion(token) });
    registeredFor = uid;
  } catch {
    // No FCM credentials yet, emulator, or offline: in-app notifications still work.
  }
}

/**
 * Local (on-device) notification. Used to alert faculty/students about new notification records
 * while the app is running, since push delivery needs the Cloud Functions. Not on web.
 */
export async function showLocalNotification(title: string, body: string, data: Record<string, string> = {}) {
  if (Platform.OS === 'web') return;
  try {
    const { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') return;
    await Notifications.scheduleNotificationAsync({ content: { title, body, data }, trigger: null });
  } catch {
    // Notifications unavailable on this device: the in-app list still shows it.
  }
}
