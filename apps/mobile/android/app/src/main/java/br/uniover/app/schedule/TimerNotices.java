package br.uniover.app.schedule;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;

/** What the person sees of the timer of a TV without the page. */
final class TimerNotices extends Notices {

    private static final String WORKING_CHANNEL = "tv-timer-working";
    private static final String RESULT_CHANNEL = "tv-timer";

    TimerNotices(Context context) {
        super(
            context,
            new NotificationChannel(WORKING_CHANNEL, "Desligando a TV", NotificationManager.IMPORTANCE_LOW),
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
        manager.notify(tv, TIMER_RESULT, notification);
    }

    private Notification.Builder builder(String channel) {
        return builder(channel, android.R.drawable.ic_lock_power_off, new Intent());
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
