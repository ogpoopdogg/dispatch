package com.eandc.dispatch;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;

/**
 * The dispatch page's mic (replaces @capacitor-community/speech-recognition for listening).
 *
 * Why our own: the phone's speech engine plays its own long start and stop beeps, and the old plugin made a
 * brand new speech engine on every tap (slow to start, and on some phones "busy" right after the last listen),
 * and it never told the page when listening failed. Here:
 *  - one speech engine is kept and reused, so listening starts as soon as the mic is tapped;
 *  - the phone's own beeps are muted while the mic is on, and the page gets one very short click instead
 *    (played the moment the mic is tapped, on the alarm volume so the muting doesn't swallow it);
 *  - every listen ends with one "end" event (with the reason), so the page always knows where it stands;
 *  - "busy" / a failed start is tried again once by itself.
 *
 * Events ("mic"): { type: ready | partial | end, session, matches?, error? }
 * error on end: '' (words or a normal stop), 'no-speech', 'busy', 'denied', 'failed'.
 */
@CapacitorPlugin(name = "Mic", permissions = { @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO }) })
public class MicPlugin extends Plugin {

    private static final int[] MUTED_STREAMS = { AudioManager.STREAM_MUSIC, AudioManager.STREAM_NOTIFICATION, AudioManager.STREAM_SYSTEM };
    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer rec;
    private int session = 0;       // the listen that's current; events from older ones are dropped
    private boolean active = false; // a listen is running (started and not ended yet)
    private final boolean[] mutedByUs = new boolean[MUTED_STREAMS.length];
    private final Runnable unmuteNow = this::unmute;
    private final Runnable unmuteSafety = this::unmute;
    private AudioTrack click;

    @Override
    public void load() {
        main.post(this::engine); // warm: the first tap starts listening without setting anything up
    }

    @PluginMethod
    public void available(PluginCall call) {
        call.resolve(new JSObject().put("available", SpeechRecognizer.isRecognitionAvailable(getContext())));
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            requestPermissionForAlias("mic", call, "micPermission");
            return;
        }
        begin(call);
    }

    @PermissionCallback
    private void micPermission(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) begin(call);
        else call.reject("denied", "denied");
    }

    private void begin(PluginCall call) {
        final String language = call.getString("language", "en-CA");
        final int maxResults = call.getInt("maxResults", 5);
        final boolean tick = Boolean.TRUE.equals(call.getBoolean("tick", true));
        if (tick) playClick(); // right away, before anything else
        main.post(() -> {
            if (!SpeechRecognizer.isRecognitionAvailable(getContext())) { call.reject("unavailable", "unavailable"); return; }
            final int s = ++session;
            mute();
            listen(s, language, maxResults, 0);
            call.resolve(new JSObject().put("session", s));
        });
    }

    private void listen(final int s, final String language, final int maxResults, final int tries) {
        if (s != session) return;
        SpeechRecognizer r = engine();
        if (r == null) { end(s, "failed"); return; }
        try { r.cancel(); } catch (Exception e) { /* nothing running */ }
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, maxResults);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
        intent.putExtra("android.speech.extra.DICTATION_MODE", true);
        r.setRecognitionListener(new Listener(s, language, maxResults, tries));
        active = true;
        try {
            r.startListening(intent);
        } catch (Exception e) {
            dropEngine();
            if (tries < 1) main.postDelayed(() -> listen(s, language, maxResults, tries + 1), 150);
            else end(s, "failed");
        }
    }

    /** Stop listening and give the words heard so far (an "end" event follows). */
    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            if (active && rec != null) {
                try { rec.stopListening(); } catch (Exception e) { end(session, ""); }
                final int s = session;
                // Some phones never answer a stop with no words: end it anyway
                main.postDelayed(() -> { if (s == session && active) end(s, ""); }, 2500);
            }
            call.resolve();
        });
    }

    /** Stop at once, no more events for this listen. */
    @PluginMethod
    public void cancel(PluginCall call) {
        main.post(() -> {
            session++;
            active = false;
            if (rec != null) { try { rec.cancel(); } catch (Exception e) { /* */ } }
            unmuteSoon();
            call.resolve();
        });
    }

    @PluginMethod
    public void click(PluginCall call) {
        playClick();
        call.resolve();
    }

    private class Listener implements RecognitionListener {
        final int s, maxResults, tries;
        final String language;
        boolean heard = false, ready = false;

        Listener(int s, String language, int maxResults, int tries) { this.s = s; this.language = language; this.maxResults = maxResults; this.tries = tries; }

        @Override public void onReadyForSpeech(Bundle params) { ready = true; if (s == session) send(s, "ready", null, null); }
        @Override public void onBeginningOfSpeech() { }
        @Override public void onRmsChanged(float rmsdB) { }
        @Override public void onBufferReceived(byte[] buffer) { }
        @Override public void onEndOfSpeech() { }
        @Override public void onEvent(int eventType, Bundle params) { }

        @Override public void onPartialResults(Bundle b) {
            ArrayList<String> m = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            if (s != session || m == null || m.isEmpty() || m.get(0) == null || m.get(0).trim().isEmpty()) return;
            heard = true;
            send(s, "partial", m, null);
        }

        @Override public void onResults(Bundle b) {
            if (s != session) return;
            ArrayList<String> m = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            if (m != null && !m.isEmpty() && m.get(0) != null && !m.get(0).trim().isEmpty()) send(s, "partial", m, null);
            end(s, "");
        }

        @Override public void onError(int error) {
            if (s != session) return;
            boolean busy = error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || error == SpeechRecognizer.ERROR_CLIENT
                || (Build.VERSION.SDK_INT >= 31 && error == SpeechRecognizer.ERROR_SERVER_DISCONNECTED);
            // Busy or a failed start before it ever listened: a fresh engine, tried again once
            if (busy && !ready && !heard && tries < 1) {
                dropEngine();
                main.postDelayed(() -> listen(s, language, maxResults, tries + 1), 200);
                return;
            }
            if (busy) dropEngine();
            String why = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ? "no-speech"
                : error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "denied"
                : busy ? "busy" : "failed";
            end(s, heard ? "" : why);
        }
    }

    private void end(int s, String error) {
        if (s != session || !active) return;
        active = false;
        unmuteSoon();
        send(s, "end", null, error);
    }

    private void send(int s, String type, ArrayList<String> matches, String error) {
        JSObject o = new JSObject();
        o.put("type", type);
        o.put("session", s);
        if (matches != null) o.put("matches", new JSArray(matches));
        if (error != null) o.put("error", error);
        notifyListeners("mic", o);
    }

    private SpeechRecognizer engine() {
        if (rec == null) {
            try { rec = SpeechRecognizer.createSpeechRecognizer(getContext()); } catch (Exception e) { rec = null; }
        }
        return rec;
    }

    private void dropEngine() {
        if (rec == null) return;
        try { rec.destroy(); } catch (Exception e) { /* */ }
        rec = null;
    }

    /* ---- The phone's own beeps: muted while the mic is on, back on a moment after it stops ---- */
    private void mute() {
        main.removeCallbacks(unmuteNow);
        main.removeCallbacks(unmuteSafety);
        main.postDelayed(unmuteSafety, 150000); // never left muted, whatever happens
        AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return;
        for (int i = 0; i < MUTED_STREAMS.length; i++) {
            if (mutedByUs[i]) continue;
            try {
                if (am.isStreamMute(MUTED_STREAMS[i])) continue; // already off: leave it to the person
                am.adjustStreamVolume(MUTED_STREAMS[i], AudioManager.ADJUST_MUTE, 0);
                mutedByUs[i] = true;
            } catch (Exception e) { /* Do Not Disturb rules can refuse: the beep plays on that stream */ }
        }
    }

    // The phone's stop beep comes just after it stops listening: stay muted a moment longer
    private void unmuteSoon() {
        main.removeCallbacks(unmuteNow);
        main.postDelayed(unmuteNow, 700);
    }

    private void unmute() {
        main.removeCallbacks(unmuteNow);
        main.removeCallbacks(unmuteSafety);
        if (active) { main.postDelayed(unmuteSafety, 150000); return; } // listening again: stay muted
        AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        for (int i = 0; i < MUTED_STREAMS.length; i++) {
            if (!mutedByUs[i]) continue;
            mutedByUs[i] = false;
            try { if (am != null) am.adjustStreamVolume(MUTED_STREAMS[i], AudioManager.ADJUST_UNMUTE, 0); } catch (Exception e) { /* */ }
        }
    }

    /* ---- The short click: 40 ms, played on the alarm volume so the muted streams don't swallow it ---- */
    private void playClick() {
        try {
            AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            if (am != null && am.getRingerMode() != AudioManager.RINGER_MODE_NORMAL) return; // phone on silent or vibrate
            if (click == null) click = makeClick();
            if (click == null) return;
            click.stop();
            click.reloadStaticData();
            click.play();
        } catch (Exception e) { click = null; }
    }

    private AudioTrack makeClick() {
        final int rate = 44100, n = rate * 40 / 1000;
        short[] pcm = new short[n];
        for (int i = 0; i < n; i++) {
            double t = (double) i / rate;
            double env = Math.min(1.0, i / (rate * 0.003)) * Math.exp(-t * 90); // 3 ms in, quick fade out
            double f = 1500 + 500 * (1 - (double) i / n);                        // a small downward chirp
            pcm[i] = (short) (Math.sin(2 * Math.PI * f * t) * env * 0.30 * Short.MAX_VALUE);
        }
        AudioTrack tr = new AudioTrack.Builder()
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(n * 2)
            .setTransferMode(AudioTrack.MODE_STATIC)
            .build();
        tr.write(pcm, 0, n);
        return tr;
    }

    @Override
    protected void handleOnPause() {
        // The app went to the background: stop listening and give the sound back
        main.post(() -> {
            if (active) { end(session, ""); session++; if (rec != null) { try { rec.cancel(); } catch (Exception e) { /* */ } } }
            unmute();
        });
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        main.removeCallbacksAndMessages(null);
        active = false;
        unmute();
        dropEngine();
        if (click != null) { try { click.release(); } catch (Exception e) { /* */ } click = null; }
        super.handleOnDestroy();
    }
}
