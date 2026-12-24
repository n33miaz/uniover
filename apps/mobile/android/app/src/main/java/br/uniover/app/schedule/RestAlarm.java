package br.uniover.app.schedule;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import br.uniover.app.tv.core.TvError;

/**
 * One exact alarm for the rest. This kind also rings while the phone saves battery, and Android does not show it as the
 * next alarm of the phone.
 */
final class RestAlarm implements RestReminder.Alarm {

    static final String RING = "br.uniover.app.schedule.REST";
    private static final String AT = "at";

    private final ExactAlarms alarms;

    RestAlarm(Context context) {
        alarms = new ExactAlarms(context);
    }

    @Override
    public void set(long at) throws TvError {
        alarms.set(ringing(at), (manager, ringing) ->
            manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ringing)
        );
    }

    @Override
    public void cancel() {
        alarms.cancel(ringing(0));
    }

    /** The instant goes in the alarm, which may ring in another process. */
    private PendingIntent ringing(long at) {
        return alarms.ringing(RestReceiver.class, new Intent(RING).putExtra(AT, at));
    }

    /** The end of the rest of an alarm that rang. */
    static long atOf(Intent intent) {
        return intent.getLongExtra(AT, 0);
    }
}
