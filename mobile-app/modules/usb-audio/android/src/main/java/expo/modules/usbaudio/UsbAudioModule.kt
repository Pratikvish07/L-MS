package expo.modules.usbaudio

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Lists the phone's audio inputs so the classroom recorder can confirm the USB collar mic
 * is connected before recording (SRS FR-DEV-008 / FR-REC-005 / 9.2).
 * Android routes recording to a connected USB mic by default; this only checks it is there.
 */
class UsbAudioModule : Module() {
  private fun isUsb(type: Int) =
    type == AudioDeviceInfo.TYPE_USB_DEVICE ||
      type == AudioDeviceInfo.TYPE_USB_HEADSET ||
      type == AudioDeviceInfo.TYPE_USB_ACCESSORY

  override fun definition() = ModuleDefinition {
    Name("UsbAudio")

    Function("getInputDevices") {
      val context = appContext.reactContext ?: return@Function emptyList<Map<String, Any>>()
      val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      audio.getDevices(AudioManager.GET_DEVICES_INPUTS).map { device ->
        mapOf(
          "id" to device.id,
          "type" to device.type,
          "name" to device.productName.toString(),
          "usb" to isUsb(device.type),
        )
      }
    }
  }
}
