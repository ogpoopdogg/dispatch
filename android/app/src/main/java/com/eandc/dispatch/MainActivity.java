package com.eandc.dispatch;

import android.app.NotificationManager;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    // Must match ANDROID_CHANNEL_ID in functions/index.js. Android fixes a channel's sound when it is
    // first created; a sound picked in Settings gets its own channel instead (AlertSounds), and
    // MainPhoneMessagingService points each alert at it. This channel always stays as the safe fallback.
    public static final String ALERT_CHANNEL_ID = "dispatch_alerts_v1";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SmsSenderPlugin.class);
        registerPlugin(MicPlugin.class);
        registerPlugin(AlertSoundPlugin.class);
        super.onCreate(savedInstanceState);
        createAlertChannel();
    }

    private void createAlertChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(ALERT_CHANNEL_ID) != null) return;

        AlertSounds.makeChannel(nm, ALERT_CHANNEL_ID, "New requests", AlertSounds.appSound(this));
    }
}
