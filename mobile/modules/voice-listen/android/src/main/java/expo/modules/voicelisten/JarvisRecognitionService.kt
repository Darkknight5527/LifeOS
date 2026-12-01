package expo.modules.voicelisten

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.SpeechRecognizer

/**
 * An assistant app must name a speech recogniser. This one simply passes
 * everything on to the phone's real recogniser (Google's), so voice typing in
 * other apps keeps working exactly as before when LifeOS is the assistant.
 */
class JarvisRecognitionService : RecognitionService() {
  private val main = Handler(Looper.getMainLooper())
  private var inner: SpeechRecognizer? = null

  override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) {
    if (listener == null) return
    main.post {
      stopInner()
      val target = Recognizers.pick(this)
      if (target == null) {
        safe { listener.error(SpeechRecognizer.ERROR_CLIENT) }
        return@post
      }
      val r = SpeechRecognizer.createSpeechRecognizer(this, target)
      inner = r
      r.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) = safe { listener.readyForSpeech(params ?: Bundle()) }
        override fun onBeginningOfSpeech() = safe { listener.beginningOfSpeech() }
        override fun onRmsChanged(rmsdB: Float) = safe { listener.rmsChanged(rmsdB) }
        override fun onBufferReceived(buffer: ByteArray?) = safe { if (buffer != null) listener.bufferReceived(buffer) }
        override fun onEndOfSpeech() = safe { listener.endOfSpeech() }
        override fun onError(error: Int) = safe { listener.error(error) }
        override fun onResults(results: Bundle?) = safe { listener.results(results ?: Bundle()) }
        override fun onPartialResults(partialResults: Bundle?) = safe { listener.partialResults(partialResults ?: Bundle()) }
        override fun onEvent(eventType: Int, params: Bundle?) {}
      })
      try {
        r.startListening(recognizerIntent ?: Intent())
      } catch (_: Exception) {
        safe { listener.error(SpeechRecognizer.ERROR_CLIENT) }
      }
    }
  }

  override fun onStopListening(listener: Callback?) {
    main.post { inner?.stopListening() }
  }

  override fun onCancel(listener: Callback?) {
    main.post { stopInner() }
  }

  override fun onDestroy() {
    main.post { stopInner() }
    super.onDestroy()
  }

  private fun stopInner() {
    try {
      inner?.cancel()
      inner?.destroy()
    } catch (_: Exception) {
    }
    inner = null
  }

  private fun safe(block: () -> Unit) {
    try {
      block()
    } catch (_: Exception) {
    }
  }
}
