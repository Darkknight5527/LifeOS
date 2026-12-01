package expo.modules.voicelisten

import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Speech to text for JARVIS with Android's SpeechRecognizer. Sends "onVoice"
 * events: { kind: "partial" | "final" | "level" | "error" | "end", text?, level?, code? }.
 */
class VoiceListenModule : Module() {
  private val ctx: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val main = Handler(Looper.getMainLooper())
  private var rec: SpeechRecognizer? = null
  private var lastLevelAt = 0L

  override fun definition() = ModuleDefinition {
    Name("VoiceListen")
    Events("onVoice")

    Function("available") { Recognizers.pick(ctx) != null }

    Function("start") { lang: String ->
      main.post { startNow(lang) }
      true
    }

    Function("stop") {
      main.post { rec?.stopListening() }
      true
    }

    // Is LifeOS the phone's assistant app?
    Function("isAssistant") {
      val cr = ctx.contentResolver
      val pkg = ctx.packageName
      listOf("assistant", "voice_interaction_service").any { key ->
        (try { Settings.Secure.getString(cr, key) } catch (_: Exception) { null })?.startsWith("$pkg/") == true
      }
    }

    // Opens the screen where the default assistant app is chosen.
    Function("openAssistantSettings") {
      val tries = listOf(
        Intent(Settings.ACTION_VOICE_INPUT_SETTINGS),
        Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS),
        Intent(Settings.ACTION_SETTINGS)
      )
      tries.any { i ->
        try {
          ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
          true
        } catch (_: Exception) {
          false
        }
      }
    }

    Function("cancel") {
      main.post { destroy() }
      true
    }

    OnDestroy { main.post { destroy() } }
  }

  private fun send(kind: String, extra: Map<String, Any?> = emptyMap()) {
    sendEvent("onVoice", mapOf("kind" to kind) + extra)
  }

  private fun destroy() {
    try {
      rec?.cancel()
      rec?.destroy()
    } catch (_: Exception) {
    }
    rec = null
  }

  private fun startNow(lang: String) {
    destroy()
    // Use the phone's real recogniser by name: when LifeOS is the assistant,
    // the "default" one would be LifeOS's own pass-through.
    val target = Recognizers.pick(ctx)
    if (target == null) {
      send("error", mapOf("code" to "unavailable"))
      return
    }
    val r = SpeechRecognizer.createSpeechRecognizer(ctx, target)
    rec = r
    r.setRecognitionListener(object : RecognitionListener {
      override fun onReadyForSpeech(params: Bundle?) {}
      override fun onBeginningOfSpeech() {}
      override fun onRmsChanged(rmsdB: Float) {
        val now = System.currentTimeMillis()
        if (now - lastLevelAt < 80) return
        lastLevelAt = now
        // roughly -2..10 dB → 0..1
        send("level", mapOf("level" to ((rmsdB + 2f) / 12f).coerceIn(0f, 1f).toDouble()))
      }
      override fun onBufferReceived(buffer: ByteArray?) {}
      override fun onEndOfSpeech() {}
      override fun onError(error: Int) {
        val code = when (error) {
          SpeechRecognizer.ERROR_NO_MATCH -> "no-match"
          SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "speech-timeout"
          SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
          SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT, SpeechRecognizer.ERROR_SERVER -> "network"
          SpeechRecognizer.ERROR_AUDIO -> "audio-capture"
          else -> "error-$error"
        }
        send("error", mapOf("code" to code))
        destroy()
      }
      override fun onResults(results: Bundle?) {
        val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull() ?: ""
        send("final", mapOf("text" to text))
        destroy()
      }
      override fun onPartialResults(partial: Bundle?) {
        val text = partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull() ?: return
        if (text.isNotBlank()) send("partial", mapOf("text" to text))
      }
      override fun onEvent(eventType: Int, params: Bundle?) {}
    })
    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
      putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
      putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L)
      putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.packageName)
    }
    try {
      r.startListening(intent)
    } catch (e: Exception) {
      send("error", mapOf("code" to "audio-capture"))
      destroy()
    }
  }
}
