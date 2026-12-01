package com.eandc.dispatch;

import android.database.Cursor;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.HashSet;
import java.util.Set;

/**
 * Settings > Alert sound: every sound on the phone, to hear and pick for alerts (see AlertSounds).
 * list:  {sounds: [{uri, title, kind}]} kind = app | notification | alarm | ringtone
 * get:   {uri, title} ('' = the app's own alarm)
 * set:   {uri, title} uses it for alerts from now on
 * play:  {uri, ms} plays it once (stops after ms, 7 s if not given); stop: stops it
 */
@CapacitorPlugin(name = "AlertSound")
public class AlertSoundPlugin extends Plugin {

    private Ringtone playing;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable stopper = this::stopNow;

    @PluginMethod
    public void list(PluginCall call) {
        new Thread(() -> {
            JSArray out = new JSArray();
            Set<String> seen = new HashSet<>();
            JSObject own = new JSObject();
            own.put("uri", AlertSounds.appSound(getContext()).toString());
            own.put("title", "E&C Dispatch alarm");
            own.put("kind", "app");
            out.put(own);
            add(out, seen, RingtoneManager.TYPE_NOTIFICATION, "notification");
            add(out, seen, RingtoneManager.TYPE_ALARM, "alarm");
            add(out, seen, RingtoneManager.TYPE_RINGTONE, "ringtone");
            JSObject r = new JSObject();
            r.put("sounds", out);
            call.resolve(r);
        }).start();
    }

    private void add(JSArray out, Set<String> seen, int type, String kind) {
        Cursor c = null;
        try {
            RingtoneManager rm = new RingtoneManager(getContext());
            rm.setType(type);
            c = rm.getCursor();
            while (c != null && c.moveToNext()) {
                Uri u = rm.getRingtoneUri(c.getPosition());
                if (u == null) continue;
                String s = u.toString();
                if (!seen.add(s)) continue;
                JSObject o = new JSObject();
                o.put("uri", s);
                o.put("title", c.getString(RingtoneManager.TITLE_COLUMN_INDEX));
                o.put("kind", kind);
                out.put(o);
            }
        } catch (Exception ignored) {
            // one kind of sound the phone won't list: the others still show
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) { }
        }
    }

    @PluginMethod
    public void get(PluginCall call) {
        String[] cur = AlertSounds.current(getContext());
        JSObject r = new JSObject();
        r.put("uri", cur[0]);
        r.put("title", cur[1]);
        call.resolve(r);
    }

    @PluginMethod
    public void set(PluginCall call) {
        try {
            AlertSounds.choose(getContext(), call.getString("uri", ""), call.getString("title", ""));
            get(call);
        } catch (Exception e) {
            call.reject("Couldn’t use that sound: " + e.getMessage());
        }
    }

    @PluginMethod
    public void play(PluginCall call) {
        String uri = call.getString("uri", "");
        int ms = call.getInt("ms", 7000);
        main.post(() -> {
            stopNow();
            try {
                Ringtone r = RingtoneManager.getRingtone(getContext(), uri.isEmpty() ? AlertSounds.appSound(getContext()) : Uri.parse(uri));
                if (r == null) { call.reject("This phone can’t play that sound."); return; }
                r.setAudioAttributes(AlertSounds.attrs());
                r.play();
                playing = r;
                main.postDelayed(stopper, Math.max(500, Math.min(ms, 30000)));
                call.resolve();
            } catch (Exception e) {
                call.reject("Couldn’t play that sound: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> { stopNow(); call.resolve(); });
    }

    private void stopNow() {
        main.removeCallbacks(stopper);
        if (playing != null) {
            try { playing.stop(); } catch (Exception ignored) { }
            playing = null;
        }
    }

    @Override
    protected void handleOnDestroy() { stopNow(); }
}
