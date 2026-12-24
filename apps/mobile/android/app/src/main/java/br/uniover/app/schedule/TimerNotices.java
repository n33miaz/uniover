package br.uniover.app.schedule;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import br.uniover.app.MainActivity;

/** What the person sees without the page. Without the permission of Android nothing shows, and the timer goes on. */
final class TimerNotices {

    static final int WORKING = 1;
    private static final int RESULT = 2;
    private static final String WORKING_CHANNEL = "tv-timer-working";
    private static final String RESULT_CHANNEL = "tv-timer";

    private final Context context;
    private final NotificationManager manager;

    TimerNotices(Context context) {
        this.context = context;
        manager = context.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(
            new NotificationChannel(WORKING_CHANNEL, "Desligando a TV", NotificationManager.IMPORTANCE_LOW)
        );
        manager.createNotificationChannel(
            new NotificationChannel(RESULT_CHANNEL, "Desligamento agendado da TV", NotificationManager.IMPORTANCE_DEFAULT)
        );
    }

    /** Android asks for one while an app works without a screen. */
    Notification working() {
        return builder(WORKING_CHANNEL).setContentTitle("Desligando a TV").setOngoing(true).build();
    }

    void result(String tv, String name, String result) {
        Notification notification = builder(RESULT_CHANNEL)
            .setContentTitle(name == null ? "TV" : name)
            .setContentText(text(result))
            .setAutoCancel(true)
            .build();
        manager.notify(tv, RESULT, notification);
    }

    private Notification.Builder builder(String channel) {
        return new Notification.Builder(context, channel)
            .setSmallIcon(android.R.drawable.ic_lock_power_off)
            .setContentIntent(
                PendingIntent.getActivity(
                    context,
                    0,
                    new Intent(context, MainActivity.class),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
                )
            );
    }

    /** The same words as the page (`tv.power.schedule.result-*`). */
    static String text(String result) {
        return switch (result) {
            case Timer.OFF -> "TV desligada";
            case Timer.ALREADY_OFF -> "TV já desligada";
            case Timer.UNCERTAIN -> "Estado incerto";
            case Timer.MISSED -> "Horário perdido: a TV não foi desligada";
            default -> "Falha ao desligar";
        };
    }
}
