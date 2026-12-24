package br.uniover.app.schedule;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import br.uniover.app.tv.core.TvError;

/**
 * The alarm clock of Android, one alarm per TV. It is the only kind for which Android leaves deep sleep before the time,
 * which gives the network back to the app; the phone shows it as its next alarm.
 */
final class SystemAlarm implements Timers.Alarm {

    static final String RING = "br.uniover.app.schedule.RING";
    private static final String SCHEME = "uniover-timer";

    private final Context context;
    private final ExactAlarms alarms;

    SystemAlarm(Context context) {
        this.context = context;
        alarms = new ExactAlarms(context);
    }

    @Override
    public void set(String tv, long at) throws TvError {
        alarms.set(ringing(tv), (manager, ringing) ->
            manager.setAlarmClock(new AlarmManager.AlarmClockInfo(at, Notices.opening(context, new Intent())), ringing)
        );
    }

    @Override
    public void cancel(String tv) {
        alarms.cancel(ringing(tv));
    }

    /** The address tells the alarm of one TV from another's. */
    private PendingIntent ringing(String tv) {
        return alarms.ringing(TimerReceiver.class, new Intent(RING, Uri.fromParts(SCHEME, tv, null)));
    }

    /** The TV of an alarm that rang. */
    static String tvOf(Intent intent) {
        Uri address = intent.getData();
        return address == null ? null : address.getSchemeSpecificPart();
    }
}
