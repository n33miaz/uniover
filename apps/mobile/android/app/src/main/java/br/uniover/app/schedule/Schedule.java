package br.uniover.app.schedule;

import android.content.Context;
import android.os.SystemClock;
import br.uniover.app.tv.core.KeystoreVault;
import br.uniover.app.tv.core.PairedPower;
import br.uniover.app.tv.core.TvError;
import java.io.File;

/** The timers of this process, for the page, for the alarms and for the start of the phone. */
final class Schedule {

    private static Schedule shared;

    /** The app is on the screen: the page tells the result. */
    static volatile boolean visible;

    final Timers timers;
    final TimerNotices notices;
    final ScheduleLimits limits = new ScheduleLimits();
    private final Context context;

    static synchronized Schedule of(Context context) {
        Context app = context.getApplicationContext();
        if (shared == null || shared.context != app) {
            shared = new Schedule(app);
        }
        return shared;
    }

    private Schedule(Context context) {
        this.context = context;
        PairedPower power = PairedPower.of(context);
        notices = new TimerNotices(context);
        timers = new Timers(
            new TimerFile(new File(context.getNoBackupFilesDir(), "tv-timers"), new KeystoreVault()),
            new SystemAlarm(context),
            new Timers.Tvs() {
                @Override
                public void check(String tv) throws TvError {
                    power.check(tv);
                }

                @Override
                public String off(String tv, Timers.Step sending) throws TvError {
                    return power.off(tv, sending::run);
                }
            },
            limits,
            System::currentTimeMillis,
            SystemClock::elapsedRealtime,
            SystemClock::sleep,
            (tv, result) -> {
                if (!visible) {
                    notices.result(tv, power.name(tv), result);
                }
            }
        );
    }
}
