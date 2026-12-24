package br.uniover.app.tv.core;

import java.net.Socket;

/** A notice the person asked the TV to show, which ends when it is answered or when the person leaves. */
public final class TvQuestion {

    private final Runnable onShown;
    private volatile boolean shown;
    private Socket socket;
    private boolean cancelled;

    public TvQuestion(Runnable onShown) {
        this.onShown = onShown;
    }

    /** The connection that keeps the notice; {@link #cancel} closes it. */
    public synchronized void use(Socket now) {
        socket = now;
        if (cancelled) {
            Dialer.closeQuietly(now);
        }
    }

    public void show() {
        shown = true;
        onShown.run();
    }

    boolean shown() {
        return shown;
    }

    public synchronized void refuseCancelled() throws TvError {
        if (cancelled) {
            throw new TvError(TvError.CANCELLED);
        }
    }

    public synchronized void cancel() {
        cancelled = true;
        Dialer.closeQuietly(socket);
    }
}
