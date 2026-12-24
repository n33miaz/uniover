package br.uniover.app.schedule;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;

/** The notification of the end of a rest: it vibrates as the page does, and makes no sound. */
final class RestNotices extends Notices implements RestReminder.Notice {

    /** The wait Android starts with, then {@code REST_VIBRATION} of the page. */
    static final long[] VIBRATION = { 0, 200, 100, 200 };
    /** The same words as the page ({@code training.live.rest-over}). */
    static final String TITLE = "Descanso terminou";
    static final String CHANNEL = "rest-end";

    RestNotices(Context context) {
        super(context, channel());
    }

    private static NotificationChannel channel() {
        // Below this importance Android does not vibrate.
        NotificationChannel channel = new NotificationChannel(
            CHANNEL,
            "Fim do descanso",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        channel.setSound(null, null);
        channel.enableVibration(true);
        channel.setVibrationPattern(VIBRATION);
        return channel;
    }

    @Override
    public void show() {
        manager.notify(
            REST,
            builder(CHANNEL, android.R.drawable.ic_popup_reminder, new Intent(UniOverRest.OPEN))
                .setContentTitle(TITLE)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .build()
        );
    }

    @Override
    public void clear() {
        manager.cancel(REST);
    }
}
