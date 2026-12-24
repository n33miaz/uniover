package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.Dialer;
import java.net.Socket;
import java.util.concurrent.Future;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Closes a connection when what is done inside it takes too long in all; a read timeout starts again at every byte. */
final class Deadline implements AutoCloseable {

    private static final ScheduledThreadPoolExecutor TIMER = new ScheduledThreadPoolExecutor(1, work ->
        daemon(work, "tv-samsung-deadline")
    );

    static {
        TIMER.setRemoveOnCancelPolicy(true);
    }

    private final Future<?> closing;

    Deadline(Socket plain, long ms) {
        closing = TIMER.schedule(() -> Dialer.closeQuietly(plain), ms, TimeUnit.MILLISECONDS);
    }

    static Thread daemon(Runnable work, String name) {
        Thread thread = new Thread(work, name);
        thread.setDaemon(true);
        return thread;
    }

    @Override
    public void close() {
        closing.cancel(false);
    }
}
