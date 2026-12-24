package br.uniover.app.schedule;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import br.uniover.app.tv.core.TvError;

/** What the exact alarms of the app share: the leave of Android, and the receiver that hears them. */
final class ExactAlarms {

    /** Which of the exact alarms of Android it is. */
    interface Kind {
        void set(AlarmManager manager, PendingIntent ringing);
    }

    private final Context context;
    private final AlarmManager manager;

    ExactAlarms(Context context) {
        this.context = context;
        manager = context.getSystemService(AlarmManager.class);
    }

    /** Takes the place of the alarm with the same {@code ringing}. */
    void set(PendingIntent ringing, Kind kind) throws TvError {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !manager.canScheduleExactAlarms()) {
            throw new TvError(Timers.NO_ALARM);
        }
        try {
            kind.set(manager, ringing);
        } catch (SecurityException e) {
            // Taken back between the question and the alarm.
            throw new TvError(Timers.NO_ALARM);
        }
    }

    void cancel(PendingIntent ringing) {
        manager.cancel(ringing);
    }

    /** The action and the address tell one alarm from another; the extras do not. */
    PendingIntent ringing(Class<? extends BroadcastReceiver> receiver, Intent intent) {
        return PendingIntent.getBroadcast(
            context,
            0,
            intent.setClass(context, receiver),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
    }
}
