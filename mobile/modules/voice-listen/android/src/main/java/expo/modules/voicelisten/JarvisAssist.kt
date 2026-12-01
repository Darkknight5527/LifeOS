package expo.modules.voicelisten

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService

/** LifeOS as the phone's assistant. Nothing runs in the background. */
class JarvisAssistService : VoiceInteractionService()

class JarvisSessionService : VoiceInteractionSessionService() {
  override fun onNewSession(args: Bundle?): VoiceInteractionSession = JarvisSession(this)
}

/** Holding the power button (or the assistant gesture): open LifeOS with JARVIS listening. */
class JarvisSession(service: JarvisSessionService) : VoiceInteractionSession(service) {
  override fun onShow(args: Bundle?, showFlags: Int) {
    super.onShow(args, showFlags)
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("lifeos://jarvis?listen=1"))
      .setPackage(context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startAssistantActivity(intent)
      else context.startActivity(intent)
    } catch (_: Exception) {
      try {
        context.startActivity(intent)
      } catch (_: Exception) {
      }
    }
    hide()
  }
}
