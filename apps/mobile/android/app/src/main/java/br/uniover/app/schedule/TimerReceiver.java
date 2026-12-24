package br.uniover.app.schedule;

import android.app.AlarmManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import br.uniover.app.tv.core.TvError;

/** What Android tells the app without the page: an alarm rang, or the alarms have to be set again. */
public final class TimerReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = String.valueOf(intent.getAction());
        switch (action) {
            case SystemAlarm.RING -> TimerService.start(context, SystemAlarm.tvOf(intent));
            case Intent.ACTION_BOOT_COMPLETED -> restore(context, true);
            case Intent.ACTION_MY_PACKAGE_REPLACED,
                AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> restore(context, false);
            default -> {
                // Not one of the manifest.
            }
        }
    }

    /** The file and its key are read outside the main thread, within the time a receiver has. */
    private void restore(Context context, boolean restarted) {
        PendingResult pending = goAsync();
        Thread work = new Thread(
            () -> {
                try {
                    Schedule.of(context).timers.restore(restarted);
                } catch (TvError e) {
                    // The next opening of the app tries again.
                } finally {
                    if (pending != null) {
                        pending.finish();
                    }
                }
            },
            "tv-timers"
        );
        work.start();
    }
}
