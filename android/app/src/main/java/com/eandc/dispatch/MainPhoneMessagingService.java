package com.eandc.dispatch;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.telephony.SmsManager;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

/**
 * Texts typed on a computer, sent by the main phone even when the app is closed (Justin, 2026-12-01).
 *
 * The Cloud Function notifyMainPhoneOnText takes a waiting text for this phone (so nothing else can send
 * it) and sends a silent, high-priority push: kind=sms_send, id, to, body, key, url. Android wakes this
 * service for it even when the app is closed. It sends the text from this phone's number, then tells the
 * function (url = textResult) whether it went, with the key, so only this push can mark it.
 *
 * Every other push goes on to the Capacitor push plugin as before (super.onMessageReceived).
 */
public class MainPhoneMessagingService extends MessagingService {

    private static final String TAG = "MainPhone";
    private static final String ACTION_SENT = "com.eandc.dispatch.RELAY_SENT.";
    private static final AtomicInteger nextId = new AtomicInteger((int) (System.currentTimeMillis() & 0xFFFFF) * 16 + 7);

    // Where Firebase keeps an alert's channel (new and old spellings)
    private static final String[] CHANNEL_KEYS = { "gcm.n.android_channel_id", "gcm.notification.android_channel_id" };

    /**
     * Alerts with the app closed are shown by Firebase itself, on the channel the Cloud Function names
     * (the app's own). If a sound was picked in Settings, point the alert at that sound's channel first.
     */
    @Override
    public void handleIntent(Intent intent) {
        try {
            if (intent != null) {
                String want = null;
                for (String k : CHANNEL_KEYS) {
                    String ch = intent.getStringExtra(k);
                    if (!MainActivity.ALERT_CHANNEL_ID.equals(ch)) continue;
                    if (want == null) want = AlertSounds.channelId(this);
                    if (!want.equals(ch)) intent.putExtra(k, want);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Alert sound: kept the app's own channel: " + e.getMessage());
        }
        super.handleIntent(intent);
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage msg) {
        Map<String, String> d = msg.getData();
        if (d != null && "sms_send".equals(d.get("kind"))) {
            handle(d);
            return;
        }
        super.onMessageReceived(msg);
    }

    private void handle(Map<String, String> d) {
        String id = d.get("id"), to = d.get("to"), body = d.get("body"), key = d.get("key"), url = d.get("url");
        if (id == null || key == null || url == null) return;
        // A push can arrive twice: each text is sent once at most
        if (!firstTime(id)) return;
        String status, err = "";
        if (to == null || to.trim().isEmpty() || body == null || body.isEmpty()) {
            status = "failed";
            err = "The text or the phone number was missing.";
        } else if (ContextCompat.checkSelfPermission(this, Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            status = "failed";
            err = "The main phone isn't allowed to send texts. Open the app on it and send one text, then allow SMS.";
        } else {
            String[] r = send(to.trim(), body);
            status = r[0];
            err = r[1];
        }
        report(url, id, key, status, err);
    }

    /** Sends and waits up to 20 s for Android to say it went. Returns {status, error}. */
    private String[] send(String to, String body) {
        Context ctx = getApplicationContext();
        SmsManager sms;
        try { sms = SmsSenderPlugin.smsManager(ctx); } catch (Exception e) { sms = null; }
        if (sms == null) return new String[] { "failed", "This phone can't send texts." };
        ArrayList<String> parts = sms.divideMessage(body);
        int n = nextId.incrementAndGet();
        String action = ACTION_SENT + n;
        CountDownLatch left = new CountDownLatch(parts.size());
        AtomicReference<String> failed = new AtomicReference<>(null);
        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent intent) {
                int code = getResultCode();
                if (code != Activity.RESULT_OK) failed.compareAndSet(null, "The phone's texting service said no (" + SmsSenderPlugin.reason(code) + ").");
                left.countDown();
            }
        };
        ContextCompat.registerReceiver(ctx, receiver, new IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED);
        try {
            ArrayList<PendingIntent> sent = new ArrayList<>();
            for (int i = 0; i < parts.size(); i++) {
                Intent intent = new Intent(action).setPackage(ctx.getPackageName());
                sent.add(PendingIntent.getBroadcast(ctx, n * 8 + i, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT));
            }
            if (parts.size() == 1) sms.sendTextMessage(to, null, body, sent.get(0), null);
            else sms.sendMultipartTextMessage(to, null, parts, sent, null);
            boolean answered = left.await(20, TimeUnit.SECONDS);
            if (failed.get() != null) return new String[] { "failed", failed.get() };
            if (!answered) return new String[] { "unsure", "The main phone didn't confirm the text. Check Messages on it." };
            return new String[] { "sent", "" };
        } catch (Exception e) {
            return new String[] { "failed", "The text didn't send: " + e.getMessage() };
        } finally {
            try { ctx.unregisterReceiver(receiver); } catch (Exception ignored) { }
        }
    }

    /** Tells the Cloud Function how it went (tries 3 times; the internet can be slow to wake up). */
    private void report(String url, String id, String key, String status, String err) {
        for (int i = 0; i < 3; i++) {
            HttpURLConnection c = null;
            try {
                JSONObject o = new JSONObject();
                o.put("id", id);
                o.put("key", key);
                o.put("status", status);
                o.put("err", err);
                byte[] out = o.toString().getBytes(StandardCharsets.UTF_8);
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                try (OutputStream s = c.getOutputStream()) { s.write(out); }
                int code = c.getResponseCode();
                if (code >= 200 && code < 500) return;
            } catch (Exception e) {
                Log.w(TAG, "Couldn't report the text: " + e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
            try { Thread.sleep(1500L * (i + 1)); } catch (InterruptedException ignored) { return; }
        }
    }

    /** True the first time this text id is seen (the last 100 ids are remembered). */
    private synchronized boolean firstTime(String id) {
        SharedPreferences p = getSharedPreferences("main_phone", MODE_PRIVATE);
        String seen = p.getString("done", "");
        if (("\n" + seen + "\n").contains("\n" + id + "\n")) return false;
        String next = seen.isEmpty() ? id : seen + "\n" + id;
        String[] all = next.split("\n");
        if (all.length > 100) next = String.join("\n", java.util.Arrays.copyOfRange(all, all.length - 100, all.length));
        p.edit().putString("done", next).commit();
        return true;
    }
}
