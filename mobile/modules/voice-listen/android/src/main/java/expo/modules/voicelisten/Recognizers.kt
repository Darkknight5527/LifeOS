package expo.modules.voicelisten

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.speech.RecognitionService

/** The phone's real speech recogniser (Google's if installed), never LifeOS's own pass-through. */
object Recognizers {
  fun pick(ctx: Context): ComponentName? {
    val list = ctx.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0)
      .mapNotNull { it.serviceInfo }
      .filter { it.packageName != ctx.packageName }
    val google = list.firstOrNull { it.packageName == "com.google.android.googlequicksearchbox" }
      ?: list.firstOrNull { it.packageName.startsWith("com.google.") }
    val s = google ?: list.firstOrNull() ?: return null
    return ComponentName(s.packageName, s.name)
  }
}
