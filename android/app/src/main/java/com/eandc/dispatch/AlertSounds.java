package com.eandc.dispatch;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;

/**
 * The sound a closed app's alerts play (Settings > When the app is closed > Alert sound; Justin, 2026-12-01).
 *
 * Android fixes a notification channel's sound when the channel is made, and these phones don't show the
 * Sound option for a channel, so picking a sound makes a NEW channel with that sound and remembers its id.
 * The Cloud Function always asks for the app's own channel (dispatch_alerts_v1); MainPhoneMessagingService
 * swaps that for the chosen channel before Firebase shows the alert. The app's own channel is never deleted,
 * so if anything goes wrong the alert still sounds, with the app's alarm.
 */
public final class AlertSounds {

    private static final String PREFS = "alert_sound";
    private AlertSounds() { }

    /** The app's own alarm (res/raw/dispatch_alarm.wav). */
    public static Uri appSound(Context ctx) {
        return Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + ctx.getPackageName() + "/" + R.raw.dispatch_alarm);
    }

    public static AudioAttributes attrs() {
        return new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
    }

    private static SharedPreferences prefs(Context ctx) { return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    /** The chosen sound: {uri, title}. Blank uri = the app's own alarm. */
    public static String[] current(Context ctx) {
        SharedPreferences p = prefs(ctx);
        return new String[] { p.getString("uri", ""), p.getString("title", "") };
    }

    /** The channel alerts should use: the chosen sound's channel if it still exists, otherwise the app's own. */
    public static String channelId(Context ctx) {
        String id = prefs(ctx).getString("channel", "");
        if (id.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return MainActivity.ALERT_CHANNEL_ID;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(id) == null) return MainActivity.ALERT_CHANNEL_ID;
        return id;
    }

    /** Makes a channel with the sound and the same lock screen, vibration and light as the app's own alerts. */
    public static void makeChannel(NotificationManager nm, String id, String name, Uri sound) {
        NotificationChannel ch = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("Customer pickup requests and messages. Shows on the lock screen.");
        ch.setSound(sound, attrs());
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[] { 0, 400, 150, 400, 150, 400 });
        ch.enableLights(true);
        ch.setLightColor(0xFFFFD100);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ch);
    }

    /** Uses this sound from now on. A blank uri (or the app's own alarm) goes back to the app's own channel. */
    public static synchronized void choose(Context ctx, String uri, String title) {
        SharedPreferences p = prefs(ctx);
        String old = p.getString("channel", "");
        boolean own = uri == null || uri.isEmpty() || uri.equals(appSound(ctx).toString());
        String next = "";
        if (!own && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm == null) throw new IllegalStateException("No notification service");
            next = "dispatch_alerts_s" + System.currentTimeMillis();
            makeChannel(nm, next, "New requests (your sound)", Uri.parse(uri));
        }
        p.edit().putString("uri", own ? "" : uri).putString("title", own ? "" : (title == null ? "" : title)).putString("channel", next).commit();
        // The old chosen channel isn't needed any more (the app's own channel always stays)
        if (!old.isEmpty() && !old.equals(next) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm != null) try { nm.deleteNotificationChannel(old); } catch (Exception ignored) { }
        }
    }
}
