package br.uniover.app.tv.androidtv;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvState;
import java.io.IOException;
import java.io.OutputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLSocket;

/** One session on the remote port. A thread reads what the TV pushes and answers its pings. */
final class RemoteLink implements TvLink {

    private final SSLSocket socket;
    /** Guarded by {@link #writing}. */
    OutputStream out;
    private final PairedTv tv;
    private final TvLimits limits;
    private final TextEntry entry;
    private final Listener listener;
    private final CountDownLatch started = new CountDownLatch(1);
    private final Object stateLock = new Object();
    private final Object writing = new Object();
    private volatile boolean open = true;
    private volatile TvError why;
    private volatile int imeCounter;
    private volatile int fieldCounter;
    private int features = RemoteMessages.FEATURES;
    private TvState state = TvState.UNKNOWN;
    private boolean ended;

    RemoteLink(SSLSocket socket, PairedTv tv, TvLimits limits, TextEntry entry, Listener listener) throws TvError {
        this.socket = socket;
        this.tv = tv;
        this.limits = limits;
        this.entry = entry;
        this.listener = listener;
        try {
            socket.setSoTimeout(limits.silenceMs);
            out = socket.getOutputStream();
        } catch (IOException e) {
            close();
            throw new TvError(TvError.FAILED);
        }
        Thread reader = new Thread(this::read, "tv-read");
        reader.setDaemon(true);
        reader.start();
        try {
            if (started.await(limits.connectMs, TimeUnit.MILLISECONDS) && open) {
                return;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        close();
        throw why == null ? new TvError(TvError.UNREACHABLE) : why;
    }

    @Override
    public PairedTv tv() {
        return tv;
    }

    @Override
    public boolean isOpen() {
        return open;
    }

    // --- what the TV says -------------------------------------------------------------------------

    private void read() {
        try {
            while (open) {
                handle(Proto.read(socket.getInputStream()));
            }
        } catch (IOException e) {
            if (PinnedTls.refusedByPeer(e)) {
                why = new TvError(TvError.NOT_PAIRED);
            }
        } catch (TvError e) {
            // The answer did not go out: the session is already ending.
        }
        end();
    }

    private void handle(Proto.Message message) throws TvError {
        Proto.Message part;
        if ((part = message.message(8)) != null) {
            write(RemoteMessages.pong(part.number(1, 0)));
        } else if ((part = message.message(1)) != null) {
            features &= part.number(1, 0);
            write(RemoteMessages.configure(features));
        } else if (message.message(2) != null) {
            write(RemoteMessages.active(features));
        } else if ((part = message.message(40)) != null) {
            String power = part.number(1, 0) != 0 ? "on" : "off";
            change(new TvState(power, state.app(), state.volume()));
            started.countDown();
        } else if ((part = message.message(50)) != null) {
            int max = part.number(6, 0);
            if (max > 0) {
                int percent = Math.max(0, Math.min(100, Math.round(part.number(7, 0) * 100f / max)));
                change(new TvState(state.power(), state.app(), percent));
            }
        } else if ((part = message.message(20)) != null) {
            Proto.Message about = part.message(1);
            String app = about == null ? "" : cut(about.text(12));
            if (!app.isEmpty() && !app.equals(state.app())) {
                if (state.app() != null) {
                    entry.reset();
                }
                change(new TvState(state.power(), app, state.volume()));
            }
            field(part.message(2));
        } else if ((part = message.message(22)) != null) {
            field(part.message(2));
        } else if ((part = message.message(21)) != null) {
            imeCounter = part.number(1, 0);
            fieldCounter = part.number(2, 0);
        }
    }

    private String cut(String app) {
        return app.length() <= limits.appMax ? app : app.substring(0, limits.appMax);
    }

    private void field(Proto.Message field) {
        if (field != null) {
            entry.echo(field.text(2));
        }
    }

    private void change(TvState next) {
        synchronized (stateLock) {
            if (next.equals(state)) {
                return;
            }
            state = next;
            stateLock.notifyAll();
        }
        listener.onState(next);
    }

    // --- what the phone sends ---------------------------------------------------------------------

    /** Before the first byte a closed session is "not sent"; once the write began nobody knows, so it is uncertain. */
    private void write(Proto.Builder message) throws TvError {
        byte[] bytes = message.framed();
        synchronized (writing) {
            if (!open) {
                throw new TvError(TvError.UNREACHABLE);
            }
            try {
                out.write(bytes);
                out.flush();
                return;
            } catch (IOException e) {
                open = false;
            }
        }
        end();
        throw new TvError(TvError.UNCERTAIN);
    }

    @Override
    public void key(String key, Direction direction) throws TvError {
        Integer code = RemoteKeys.code(key);
        if (code == null) {
            throw new TvError(TvError.UNSUPPORTED);
        }
        write(RemoteMessages.key(code, direction));
    }

    /**
     * Characters with a key of their own go as keys, in the same stream as the erasing; any other text goes whole in one
     * message, because the two ways are not ordered between them.
     */
    @Override
    public void text(String text) throws TvError {
        TextEntry.Edit edit = entry.plan(text);
        // What this phone has in the field after each step, for a connection that ends in the middle.
        StringBuilder reached = new StringBuilder(edit.from());
        try {
            for (int left = edit.erase(); left > 0; left--) {
                type(RemoteKeys.DEL);
                reached.setLength(reached.offsetByCodePoints(reached.length(), -1));
            }
            if (edit.insert().codePoints().allMatch(character -> RemoteKeys.typing(character) != null)) {
                for (char character : edit.insert().toCharArray()) {
                    type(RemoteKeys.typing(character));
                    reached.append(character);
                }
            } else {
                refuseChanged();
                write(RemoteMessages.text(edit.insert(), imeCounter, fieldCounter));
            }
            entry.done();
        } catch (TvError e) {
            entry.stoppedAt(reached.toString());
            throw e;
        }
    }

    private void type(int code) throws TvError {
        refuseChanged();
        write(RemoteMessages.key(code, Direction.SHORT));
    }

    private void refuseChanged() throws TvError {
        if (entry.interrupted()) {
            throw new TvError(TvError.TEXT_CHANGED);
        }
    }

    @Override
    public void launch(String link) throws TvError {
        write(RemoteMessages.link(link));
    }

    /** The button is a toggle: it is pressed once, only with the TV on, and never again to insist. */
    @Override
    public String powerOff() throws TvError {
        synchronized (stateLock) {
            if ("off".equals(state.power())) {
                return "already_off";
            }
        }
        write(RemoteMessages.key(RemoteKeys.POWER, Direction.SHORT));
        long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(limits.powerOffConfirmMs);
        synchronized (stateLock) {
            while (open && !"off".equals(state.power())) {
                long left = TimeUnit.NANOSECONDS.toMillis(until - System.nanoTime());
                if (left <= 0) {
                    break;
                }
                try {
                    stateLock.wait(left);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
            return "off".equals(state.power()) ? "off" : "sent";
        }
    }

    // --- the end ----------------------------------------------------------------------------------

    private void end() {
        boolean first = !finished();
        close();
        if (first && started.getCount() == 0) {
            listener.onClosed(why);
        }
        started.countDown();
    }

    private synchronized boolean finished() {
        boolean before = ended;
        ended = true;
        return before;
    }

    @Override
    public void close() {
        open = false;
        Dialer.closeQuietly(socket);
        synchronized (stateLock) {
            stateLock.notifyAll();
        }
    }
}
