package br.uniover.app.schedule;

import br.uniover.app.tv.core.TvError;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.LongConsumer;
import java.util.function.LongSupplier;

/**
 * The TVs this phone turns off at a chosen time. The button is pressed once at most: what is about to be sent is written
 * down first, so neither another alarm nor another process sends it again.
 */
final class Timers {

    /** Android does not let the app set an alarm. */
    static final String NO_ALARM = "no_alarm";

    /** The alarm of the system: one per TV, a new one replaces it. */
    interface Alarm {
        void set(String tv, long at) throws TvError;

        void cancel(String tv);
    }

    interface Step {
        void run() throws TvError;
    }

    /** The TVs this phone paired. */
    interface Tvs {
        /** {@link TvError#UNKNOWN_TV}, or {@link TvError#UNSUPPORTED} for one the app cannot turn off. */
        void check(String tv) throws TvError;

        /** Reads the power and presses the button once at most. {@code sending} runs right before; if it throws, nothing is sent. */
        String off(String tv, Step sending) throws TvError;
    }

    interface Told {
        void result(String tv, String result);
    }

    /** What there is of one TV; each may be {@code null}. */
    record View(Timer active, Timer last) {}

    private final TimerFile file;
    private final Alarm alarm;
    private final Tvs tvs;
    private final ScheduleLimits limits;
    /** The time of day, which the timers follow. */
    private final LongSupplier clock;
    /** Only goes forward, for how long the tries take. */
    private final LongSupplier elapsed;
    private final LongConsumer pause;
    private final Told told;
    /** The timers being carried out now. */
    private final Set<Timer> running = new HashSet<>();
    private List<Timer> timers;

    Timers(
        TimerFile file,
        Alarm alarm,
        Tvs tvs,
        ScheduleLimits limits,
        LongSupplier clock,
        LongSupplier elapsed,
        LongConsumer pause,
        Told told
    ) {
        this.file = file;
        this.alarm = alarm;
        this.tvs = tvs;
        this.limits = limits;
        this.clock = clock;
        this.elapsed = elapsed;
        this.pause = pause;
        this.told = told;
    }

    // --- the page ---------------------------------------------------------------------------------

    /** Takes the place of the timer the TV had. */
    synchronized Timer set(String tv, long dueAt) throws TvError {
        long now = clock.getAsLong();
        if (dueAt <= now || dueAt - now > limits.maxAheadMs) {
            throw new TvError(TvError.INVALID);
        }
        tvs.check(tv);
        refuseWhileSending(tv);
        Timer timer = new Timer(tv, dueAt, Timer.PENDING);
        replaceActive(tv, timer);
        try {
            alarm.set(tv, dueAt);
        } catch (TvError e) {
            replaceActive(tv, null);
            throw e;
        }
        return timer;
    }

    synchronized void cancel(String tv) throws TvError {
        if (active(tv) == null) {
            return;
        }
        refuseWhileSending(tv);
        replaceActive(tv, null);
        alarm.cancel(tv);
    }

    synchronized View get(String tv) throws TvError {
        Timer active = active(tv);
        boolean abandoned = active != null && !running.contains(active.as(Timer.PENDING));
        if (abandoned && (isLate(active) || Timer.SENDING.equals(active.state()))) {
            // Android did not let the app run at the time, or the end of the sending could not be written down.
            finish(active, Timer.PENDING.equals(active.state()) ? Timer.MISSED : Timer.UNCERTAIN);
        }
        return new View(active(tv), find(tv, false));
    }

    private void refuseWhileSending(String tv) throws TvError {
        Timer active = active(tv);
        if (active != null && Timer.SENDING.equals(active.state())) {
            throw new TvError(TvError.BUSY);
        }
    }

    // --- the system -------------------------------------------------------------------------------

    /**
     * Android forgets the alarms when the phone restarts and when the app is stopped by hand. {@code restarted}: the phone
     * was off, so a time that passed meanwhile was missed, however recent it is.
     */
    synchronized void restore(boolean restarted) throws TvError {
        for (Timer timer : new ArrayList<>(loaded())) {
            if (!Timer.PENDING.equals(timer.state()) || running.contains(timer)) {
                continue;
            }
            if (!isKnown(timer.tv())) {
                replaceActive(timer.tv(), null);
                alarm.cancel(timer.tv());
            } else if (isLate(timer) || (restarted && timer.dueAt() <= clock.getAsLong())) {
                finish(timer, Timer.MISSED);
            } else {
                alarm.set(timer.tv(), timer.dueAt());
            }
        }
    }

    private boolean isKnown(String tv) throws TvError {
        try {
            tvs.check(tv);
            return true;
        } catch (TvError e) {
            if (TvError.UNKNOWN_TV.equals(e.code)) {
                return false;
            }
            throw e;
        }
    }

    /** The alarm of the TV rang. Returns when there is nothing left to do for it. */
    void ring(String tv) throws TvError {
        Timer timer;
        synchronized (this) {
            timer = active(tv);
            if (timer == null || !Timer.PENDING.equals(timer.state())) {
                return;
            }
            if (timer.dueAt() - clock.getAsLong() > limits.earlyMs) {
                alarm.set(tv, timer.dueAt());
                return;
            }
            if (!running.add(timer)) {
                return;
            }
        }
        try {
            String result = carryOut(timer);
            synchronized (this) {
                if (result != null || isSending(timer)) {
                    finish(timer, result == null ? Timer.UNCERTAIN : result);
                } else if (waiting(timer)) {
                    replaceActive(tv, null);
                }
            }
        } finally {
            synchronized (this) {
                running.remove(timer);
            }
        }
    }

    /** How it ended; {@code null} when there is nothing to tell, because the person changed it or the TV was forgotten. */
    private String carryOut(Timer timer) {
        long until = elapsed.getAsLong() + limits.tryForMs;
        while (true) {
            if (isLate(timer)) {
                return Timer.MISSED;
            }
            try {
                String outcome = tvs.off(timer.tv(), () -> beginSending(timer));
                // Pressed and not confirmed is as far as anybody can tell.
                return Timer.OFF.equals(outcome) || Timer.ALREADY_OFF.equals(outcome) ? outcome : Timer.UNCERTAIN;
            } catch (TvError e) {
                switch (e.code) {
                    case TvError.UNREACHABLE, TvError.NO_NETWORK -> {
                        // Nothing left the phone.
                        if (!waitsAgain(timer)) {
                            return null;
                        }
                    }
                    case TvError.UNCERTAIN -> {
                        return Timer.UNCERTAIN;
                    }
                    case TvError.EXPIRED -> {
                        return Timer.MISSED;
                    }
                    case TvError.CANCELLED, TvError.UNKNOWN_TV -> {
                        return null;
                    }
                    default -> {
                        return Timer.FAILED;
                    }
                }
            } catch (RuntimeException e) {
                return isSending(timer) ? Timer.UNCERTAIN : Timer.FAILED;
            }
            if (elapsed.getAsLong() + limits.tryEveryMs >= until) {
                return Timer.FAILED;
            }
            pause.accept(limits.tryEveryMs);
        }
    }

    private synchronized void beginSending(Timer timer) throws TvError {
        if (!waiting(timer)) {
            throw new TvError(TvError.CANCELLED);
        }
        if (isLate(timer)) {
            throw new TvError(TvError.EXPIRED);
        }
        replaceActive(timer.tv(), timer.as(Timer.SENDING));
    }

    /** {@code false} when the person changed the timer meanwhile. */
    private synchronized boolean waitsAgain(Timer timer) {
        try {
            if (isSending(timer)) {
                replaceActive(timer.tv(), timer);
            }
            return waiting(timer);
        } catch (TvError e) {
            // The file still says that it is being sent: a new process ends it as uncertain, and this one goes on.
            return true;
        }
    }

    private synchronized boolean waiting(Timer timer) throws TvError {
        return timer.equals(active(timer.tv()));
    }

    private synchronized boolean isSending(Timer timer) {
        try {
            return timer.as(Timer.SENDING).equals(active(timer.tv()));
        } catch (TvError e) {
            return true;
        }
    }

    private boolean isLate(Timer timer) {
        return clock.getAsLong() - timer.dueAt() > limits.maxLateMs;
    }

    // --- what is kept -----------------------------------------------------------------------------

    private void finish(Timer timer, String result) throws TvError {
        List<Timer> next = new ArrayList<>(loaded());
        next.removeIf(one -> one.tv().equals(timer.tv()) && !one.waits());
        next.removeIf(one -> one.waits() && one.tv().equals(timer.tv()) && one.dueAt() == timer.dueAt());
        next.add(timer.as(result));
        save(next);
        told.result(timer.tv(), result);
    }

    private void replaceActive(String tv, Timer timer) throws TvError {
        List<Timer> next = new ArrayList<>(loaded());
        next.removeIf(one -> one.waits() && one.tv().equals(tv));
        if (timer != null) {
            next.add(timer);
        }
        save(next);
    }

    private Timer active(String tv) throws TvError {
        return find(tv, true);
    }

    private Timer find(String tv, boolean waits) throws TvError {
        for (Timer timer : loaded()) {
            if (timer.tv().equals(tv) && timer.waits() == waits) {
                return timer;
            }
        }
        return null;
    }

    private void save(List<Timer> next) throws TvError {
        file.write(next);
        timers = next;
    }

    /** The first reading of a process: what another one was sending may have reached the TV. */
    private List<Timer> loaded() throws TvError {
        if (timers == null) {
            List<Timer> read = file.read();
            List<Timer> interrupted = new ArrayList<>(read);
            interrupted.removeIf(timer -> !Timer.SENDING.equals(timer.state()));
            timers = read;
            for (Timer timer : interrupted) {
                finish(timer, Timer.UNCERTAIN);
            }
        }
        return timers;
    }
}
