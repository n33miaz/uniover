package br.uniover.app.tv.core;

import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.Lock;
import java.util.function.LongSupplier;

/**
 * What is left of the time given to a request. Each wait inside it takes its own limit or this, whichever is shorter. A
 * request may also be ended before its time, and then none is left.
 */
public final class TimeLeft {

    private static final long REST_POLL_MS = 10;

    /** For what has no limit beyond the one of each wait. */
    public static final TimeLeft NO_LIMIT = new TimeLeft(() -> 0, Long.MAX_VALUE);

    private final LongSupplier clock;
    /** By {@link #clock}. */
    final long until;
    private volatile String ended;
    /** The connections that close with the request. */
    private final List<Socket> held = new ArrayList<>();

    public TimeLeft(LongSupplier clock, long until) {
        this.clock = clock;
        this.until = until;
    }

    public long ms() {
        return ended != null ? 0 : Math.max(0, until - clock.getAsLong());
    }

    public boolean ended() {
        return ms() == 0;
    }

    /** Ends the request before its time, with the code that says why. The first reason stays. */
    void end(String why) {
        if (this == NO_LIMIT) {
            return;
        }
        List<Socket> open;
        synchronized (this) {
            if (ended != null) {
                return;
            }
            ended = why;
            open = new ArrayList<>(held);
            held.clear();
        }
        open.forEach(Dialer::closeQuietly);
    }

    /** Why the request was ended, {@link TvError#EXPIRED} when only its time passed, or {@code null} while it lasts. */
    String why() {
        String why = ended;
        return why != null || !ended() ? why : TvError.EXPIRED;
    }

    /** Closes {@code socket} when the request ends. */
    void hold(Socket socket) {
        if (this == NO_LIMIT) {
            return;
        }
        synchronized (this) {
            if (ended == null) {
                held.removeIf(Socket::isClosed);
                held.add(socket);
                return;
            }
        }
        Dialer.closeQuietly(socket);
    }

    /**
     * What the request opened so far stays open after it ends: it belongs to somebody else from now on. {@code false} when
     * the request has ended already.
     */
    synchronized boolean keep() {
        if (ended()) {
            return false;
        }
        held.clear();
        return true;
    }

    /** Waits {@code ms}, or less when the request ends. */
    public void rest(long ms) throws InterruptedException {
        long until = System.nanoTime() + ms * 1_000_000;
        while (System.nanoTime() < until && !ended()) {
            Thread.sleep(Math.min(REST_POLL_MS, ms));
        }
    }

    /** Waits for {@code lock} up to {@code ms}, or less when the request ends. {@code false}: it was not taken. */
    public boolean take(Lock lock, long ms) throws InterruptedException {
        if (this == NO_LIMIT) {
            lock.lockInterruptibly();
            return true;
        }
        long started = System.nanoTime();
        long most = TimeUnit.MILLISECONDS.toNanos(ms);
        while (!ended()) {
            long rest = most - (System.nanoTime() - started);
            if (lock.tryLock(Math.min(rest, TimeUnit.MILLISECONDS.toNanos(REST_POLL_MS)), TimeUnit.NANOSECONDS)) {
                return true;
            }
            if (rest <= 0) {
                return false;
            }
        }
        return false;
    }

    /** For a wait that takes 0 as no wait at all. */
    public long atMost(long ms) {
        return Math.min(ms, ms());
    }

    /** For a connection, which takes 0 as no limit: with no time left none is made. */
    public int toConnect(int ms) throws TvError {
        int left = (int) atMost(ms);
        if (left <= 0) {
            throw new TvError(TvError.UNREACHABLE);
        }
        return left;
    }
}
