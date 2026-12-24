package br.uniover.app.schedule;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import br.uniover.app.MainActivity;

/** What the notifications of the app share. Without the permission of Android nothing shows, and the rest goes on. */
abstract class Notices {

    /** One number per kind: they share the notifications of the app. */
    static final int TIMER_WORKING = 1;
    static final int TIMER_RESULT = 2;
    static final int REST = 3;

    final NotificationManager manager;
    private final Context context;

    Notices(Context context, NotificationChannel... channels) {
        this.context = context;
        manager = context.getSystemService(NotificationManager.class);
        for (NotificationChannel channel : channels) {
            manager.createNotificationChannel(channel);
        }
    }

    /** {@code open}: what the app is told when the notification is touched. */
    Notification.Builder builder(String channel, int icon, Intent open) {
        return new Notification.Builder(context, channel).setSmallIcon(icon).setContentIntent(opening(context, open));
    }

    static PendingIntent opening(Context context, Intent open) {
        return PendingIntent.getActivity(
            context,
            0,
            open.setClass(context, MainActivity.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
    }
}
