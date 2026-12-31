package br.uniover.app.tv.core;

import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/** Turns one TV on: the wake packet, the wait for it to start and its power button, on the thread of its lane. */
final class TvTurnOn {

    /** What turning a TV on needs from its lane. */
    interface Host {
        int takeOver();
        boolean turnedSince(int asked);
        void execute(TvSessions.Task<?> task) throws TvError;
        void remove(Runnable task);
        void started(int asked, TimeLeft left);
        void finished();
        boolean rest();
        TvLook awaitOn(long ms, TvLook known, TimeLeft left);
        boolean isOpen();
        TvStatus status();
        TvLook askPower(TimeLeft left);
        TvLink open(TimeLeft left) throws TvError;
        TvLink ensureOpen(TvError failed, TimeLeft left) throws TvError;
        boolean findAgain(TvError why, TimeLeft left) throws TvError;
        void pressPower(TimeLeft left) throws TvError;
        boolean openedOnlyFor(TimeLeft left);
        void closeLink();
    }

    private final TvSessions sessions;
    private final String id;
    private final TvFamily family;
    private final Host lane;
    private final TvLimits limits;
    /** The requests to turn this TV on that were not answered yet. */
    private final Map<TimeLeft, Wake> wakes = new ConcurrentHashMap<>();

    /** {@code asked}: its turn in the lane. */
    private record Wake(int asked, TvSessions.Task<TvStatus> task) {}

    TvTurnOn(TvSessions sessions, String id, TvFamily family, Host lane) {
        this.sessions = sessions;
        this.id = id;
        this.family = family;
        this.lane = lane;
        this.limits = sessions.limits;
    }

    CompletableFuture<TvStatus> turnOnWithin(TimeLeft left) throws TvError {
        int asked = lane.takeOver();
        TvSessions.Task<TvStatus> task = new TvSessions.Task<>(() -> {
            lane.started(asked, left);
            try {
                return turnOn(left, asked);
            } finally {
                lane.finished();
            }
        });
        wakes.put(left, new Wake(asked, task));
        try {
            lane.execute(task);
        } catch (TvError e) {
            wakes.remove(left);
            throw e;
        }
        if (lane.turnedSince(asked)) {
            // Ended between the two, when it was not in the list yet.
            end(left, TvError.CANCELLED);
        }
        Future<?> expiry = sessions.timer.schedule(() -> end(left, TvError.EXPIRED), left.ms(), TimeUnit.MILLISECONDS);
        task.answer.whenComplete((done, error) -> {
            expiry.cancel(false);
            wakes.remove(left);
        });
        return task.answer;
    }

    /** Ends the requests of the turns before {@code turn}. One made meanwhile has a later turn and goes on. */
    void cancelBefore(int turn) {
        wakes.forEach((left, wake) -> {
            // The difference, because the turn may pass the largest number.
            if (wake.asked() - turn < 0) {
                end(left, TvError.CANCELLED);
            }
        });
    }

    /** A request that waits leaves the queue at once. One that runs answers when its work is over. */
    private void end(TimeLeft left, String why) {
        left.end(why);
        Wake wake = wakes.get(left);
        if (wake != null && wake.task().drop(left.why())) {
            lane.remove(wake.task());
        }
    }

    /**
     * Opens the session of a TV that gets the wake packet. Only a TV that is not there yet is tried again. One that takes
     * long is also looked for at another address, once: not at the first failure, when it may only be starting, and
     * still with time for another try after it.
     */
    private void awaitStart(long until, TimeLeft left) throws TvError {
        long seekAt = until - limits.searchMs - limits.wakeRetryMs - limits.connectMs;
        boolean sought = false;
        while (true) {
            try {
                lane.open(left);
                return;
            } catch (TvError e) {
                if (!TvError.UNREACHABLE.equals(e.code)) {
                    throw e;
                }
                if (!sought && sessions.clock.getAsLong() >= seekAt) {
                    sought = true;
                    if (lane.findAgain(e, left)) {
                        continue;
                    }
                }
                if (sessions.clock.getAsLong() >= until || !lane.rest()) {
                    throw e;
                }
            }
        }
    }

    /**
     * Ends when the TV says that it is on, or with the last thing it said. An open session is no proof. {@code expired} and
     * {@code cancelled} say that nothing was sent: after that, a request that ends early is {@code uncertain}.
     */
    private TvStatus turnOn(TimeLeft left, int asked) throws TvError {
        refuseEnded(left);
        if (lane.isOpen() && lane.askPower(left) == TvLook.ON) {
            return lane.status().turnedOn(TvLook.ON);
        }
        refuseEnded(left);
        PairedTv tv = sessions.tvs.get(id);
        boolean sent = sessions.sendWakePacket(id);
        long until = Math.min(sessions.clock.getAsLong() + family.wakeWaitMs(limits), left.until);
        TvLook last = TvLook.NOTHING;
        try (WakeCalls calls = new WakeCalls(asked, until, left)) {
            if (sent) {
                sessions.pool.execute(calls);
                awaitStart(until, left);
            }
            lane.ensureOpen(null, left);
            last = lane.awaitOn(family.wakeSettleMs(), TvLook.NOTHING, left);
            if (last != TvLook.ON) {
                calls.close();
                // What it said before the button says nothing of what the button did.
                TvLook known = left.ended() ? last : TvLook.NOTHING;
                pressOn(left);
                last = lane.awaitOn(limits.powerOnConfirmMs, known, left);
            }
        } catch (TvError e) {
            if (left.ended() || Set.of(TvError.BUSY, TvError.EXPIRED, TvError.HIDDEN).contains(e.code)) {
                throw new TvError(TvError.UNCERTAIN);
            }
            boolean silent = TvError.UNREACHABLE.equals(e.code) && !e.refused;
            throw silent && tv != null && WakePacket.of(tv.mac()) == null ? new TvError(TvError.NO_ADDRESS) : e;
        } finally {
            if (last != TvLook.ON && left.ended()) {
                release(left);
            }
        }
        if (last != TvLook.ON && left.ended()) {
            throw new TvError(TvError.UNCERTAIN);
        }
        return lane.status().turnedOn(last);
    }

    private void refuseEnded(TimeLeft left) throws TvError {
        if (left.ended()) {
            throw new TvError(left.why());
        }
    }

    /** Closes the session that a request which ended opened, unless somebody else has it or waits for this TV. */
    private void release(TimeLeft left) {
        if (lane.openedOnlyFor(left)) {
            lane.closeLink();
        }
    }

    /** A family without this button only opens. One press at most, so what the TV says next is what counts. */
    private void pressOn(TimeLeft left) throws TvError {
        if (left.ended()) {
            return;
        }
        try {
            lane.pressPower(left);
        } catch (TvError e) {
            if (!TvError.UNSUPPORTED.equals(e.code) && !TvError.UNCERTAIN.equals(e.code)) {
                throw e;
            }
        }
    }

    /**
     * Sends the wake packet again while the TV is awaited, beside the tries to connect, which may take seconds each: one
     * packet may be lost, and some TVs obey it only some time after they were turned off.
     */
    private final class WakeCalls implements Runnable, AutoCloseable {
        private final int asked;
        private final long until;
        private final TimeLeft left;
        private long sentAt = sessions.clock.getAsLong();
        private volatile boolean closed;

        WakeCalls(int asked, long until, TimeLeft left) {
            this.asked = asked;
            this.until = until;
            this.left = left;
        }

        @Override
        public void run() {
            while (!closed) {
                long now = sessions.clock.getAsLong();
                if (now >= until || !sessions.visible || lane.turnedSince(asked) || left.ended()) {
                    return;
                }
                try {
                    if (now - sentAt >= limits.wakeRetryMs) {
                        sentAt = now;
                        sessions.sendWakePacket(id);
                    }
                    Thread.sleep(TvSessions.TURN_POLL_MS);
                } catch (TvError e) {
                    // One that fails does not end the wait: the next one may leave.
                } catch (InterruptedException e) {
                    return;
                }
            }
        }

        @Override
        public void close() {
            closed = true;
        }
    }
}
