package br.uniover.app.schedule;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import br.uniover.app.tv.core.TvError;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Carries an alarm out: a TV out of reach is tried for longer than a receiver may run. Android lets an exact alarm start a
 * service in front with the app closed. One thread per alarm, so a TV does not wait for another.
 */
public final class TimerService extends Service {

    private static final String TV = "tv";

    private final AtomicInteger working = new AtomicInteger();
    private volatile int lastStart;

    static void start(Context context, String tv) {
        if (tv == null) {
            return;
        }
        ScheduleLimits limits = Schedule.of(context).limits;
        // Android only keeps the phone awake until the receiver returns; this one ends by itself.
        awake(context, limits.handoverMs);
        try {
            context.startForegroundService(new Intent(context, TimerService.class).putExtra(TV, tv));
        } catch (IllegalStateException e) {
            // Refused by Android: the work begins without the service, for as long as the process is left alone.
            carryOut(context, tv, awake(context, limits.awakeMs), () -> {});
        }
    }

    private static PowerManager.WakeLock awake(Context context, long ms) {
        PowerManager.WakeLock lock = context
            .getSystemService(PowerManager.class)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "uniover:tv-timer");
        lock.acquire(ms);
        return lock;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Schedule schedule = Schedule.of(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                Notices.TIMER_WORKING,
                schedule.notices.working(),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
            );
        } else {
            startForeground(Notices.TIMER_WORKING, schedule.notices.working());
        }
        String tv = intent == null ? null : intent.getStringExtra(TV);
        working.incrementAndGet();
        lastStart = startId;
        carryOut(this, tv, awake(this, schedule.limits.awakeMs), () -> {
            if (working.decrementAndGet() == 0) {
                // One that is still on its way has a higher number, and keeps the service.
                stopSelf(lastStart);
            }
        });
        return START_NOT_STICKY;
    }

    private static void carryOut(Context context, String tv, PowerManager.WakeLock awake, Runnable done) {
        Schedule schedule = Schedule.of(context);
        Thread work = new Thread(
            () -> {
                try {
                    schedule.timers.ring(tv);
                } catch (TvError e) {
                    // The file could not be read or written: the next opening of the app tells what is known.
                } finally {
                    if (awake.isHeld()) {
                        awake.release();
                    }
                    done.run();
                }
            },
            "tv-timer"
        );
        work.start();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
