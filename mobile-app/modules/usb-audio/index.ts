import { requireOptionalNativeModule } from 'expo';

export interface AudioInput { id: number; type: number; name: string; usb: boolean }
export type UsbMicStatus = 'connected' | 'missing' | 'unsupported';

interface UsbAudioNative { getInputDevices(): AudioInput[] }

// Null on web, iOS and in builds made before this module was added (Expo Go / old dev client).
const native = requireOptionalNativeModule<UsbAudioNative>('UsbAudio');

export function getAudioInputs(): AudioInput[] {
  try {
    return native?.getInputDevices() ?? [];
  } catch {
    return [];
  }
}

/** Whether a USB microphone is plugged in right now. 'unsupported' = this build cannot tell. */
export function usbMicStatus(): { status: UsbMicStatus; name: string } {
  if (!native) return { status: 'unsupported', name: '' };
  const usb = getAudioInputs().find((input) => input.usb);
  return usb ? { status: 'connected', name: usb.name } : { status: 'missing', name: '' };
}
