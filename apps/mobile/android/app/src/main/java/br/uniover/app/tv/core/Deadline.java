package br.uniover.app.tv.core;

import java.net.Socket;
import java.util.concurrent.Future;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * Closes a connection when what is done inside it takes too long in all. The read timeout of a socket does not do that: it
 * starts again at every byte.
 */
public final class Deadline implements AutoCloseable {

    private static final ScheduledThreadPoolExecutor TIMER = timer();

    private final Future<?> closing;
    private volatile boolean passed;

    public Deadline(Socket plain, long ms) {
        closing = TIMER.schedule(
            () -> {
                passed = true;
                Dialer.closeQuietly(plain);
            },
            ms,
            TimeUnit.MILLISECONDS
        );
    }

    private static ScheduledThreadPoolExecutor timer() {
        ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1, work -> {
            Thread thread = new Thread(work, "tv-deadline");
            thread.setDaemon(true);
            return thread;
        });
        timer.setRemoveOnCancelPolicy(true);
        return timer;
    }

    /** The time ended before the work did. */
    public boolean passed() {
        return passed;
    }

    @Override
    public void close() {
        closing.cancel(false);
    }
}
