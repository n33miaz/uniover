package br.uniover.app.schedule;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import br.uniover.app.MainActivity;
import br.uniover.app.tv.core.TvError;

/**
 * The alarm clock of Android, one alarm per TV. It is the only kind for which Android leaves deep sleep before the time,
 * which gives the network back to the app; the phone shows it as its next alarm.
 */
final class SystemAlarm implements Timers.Alarm {

    static final String RING = "br.uniover.app.schedule.RING";
    private static final String SCHEME = "uniover-timer";

    private final Context context;
    private final AlarmManager manager;

    SystemAlarm(Context context) {
        this.context = context;
        manager = context.getSystemService(AlarmManager.class);
    }

    @Override
    public void set(String tv, long at) throws TvError {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !manager.canScheduleExactAlarms()) {
            throw new TvError(Timers.NO_ALARM);
        }
        PendingIntent show = PendingIntent.getActivity(
            context,
            0,
            new Intent(context, MainActivity.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        try {
            manager.setAlarmClock(new AlarmManager.AlarmClockInfo(at, show), ringing(tv));
        } catch (SecurityException e) {
            // Taken back between the question and the alarm.
            throw new TvError(Timers.NO_ALARM);
        }
    }

    @Override
    public void cancel(String tv) {
        manager.cancel(ringing(tv));
    }

    /** The address tells the alarm of one TV from another's. */
    private PendingIntent ringing(String tv) {
        Intent intent = new Intent(RING, Uri.fromParts(SCHEME, tv, null), context, TimerReceiver.class);
        return PendingIntent.getBroadcast(
            context,
            0,
            intent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
    }

    /** The TV of an alarm that rang. */
    static String tvOf(Intent intent) {
        Uri address = intent.getData();
        return address == null ? null : address.getSchemeSpecificPart();
    }
}
