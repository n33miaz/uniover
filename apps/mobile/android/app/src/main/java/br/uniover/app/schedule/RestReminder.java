package br.uniover.app.schedule;

import br.uniover.app.tv.core.TvError;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;

/**
 * Tells the end of the rest between two sets of a workout, one at a time. Nothing is kept: a phone that restarts forgets
 * it, because a rest that old has no meaning.
 */
final class RestReminder {

    /** The alarm of the system: a new one replaces it. */
    interface Alarm {
        void set(long at) throws TvError;

        void cancel();
    }

    interface Notice {
        void show();

        void clear();
    }

    private final Alarm alarm;
    private final Notice notice;
    private final RestLimits limits;
    /** The time of day, which the page counts the rest by. */
    private final LongSupplier clock;
    /** The page tells the end by itself. */
    private final BooleanSupplier onScreen;

    RestReminder(Alarm alarm, Notice notice, RestLimits limits, LongSupplier clock, BooleanSupplier onScreen) {
        this.alarm = alarm;
        this.notice = notice;
        this.limits = limits;
        this.clock = clock;
        this.onScreen = onScreen;
    }

    /** The rest before ended or changed, also when this instant is refused. */
    void set(long at) throws TvError {
        cancel();
        long now = clock.getAsLong();
        if (at <= now || at > now + limits.maxAheadMs) {
            throw new TvError(TvError.INVALID);
        }
        alarm.set(at);
    }

    void cancel() {
        alarm.cancel();
        notice.clear();
    }

    /** The app came to the screen: the page shows how the rest is. */
    void opened() {
        notice.clear();
    }

    /** The alarm of the rest that ends {@code at} rang. */
    void ring(long at) {
        if (onScreen.getAsBoolean() || clock.getAsLong() - at > limits.maxLateMs) {
            return;
        }
        notice.show();
    }
}
