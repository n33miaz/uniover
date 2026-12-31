package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;

/**
 * The commands of one task, on one connection. After a lost one the next command connects again, so what undoes a change
 * still runs. Between two commands the TV is free for the others.
 */
final class AdbShell implements AutoCloseable {

    /** {@code ok}: the command ended with status zero. */
    record Output(boolean ok, String text) {

        /** {@code am}, {@code input} and {@code settings} may write an error and still end with zero. */
        boolean succeeded() {
            return ok && AdbText.succeeded(text);
        }
    }

    private interface Work<T> {
        T run(AdbWire wire) throws TvError;
    }

    /** The protocol carries only the text, so the shell writes the status after it. */
    private static final String STATUS = "uniover_exit=";

    private final AdbTvs adb;
    private final PairedTv tv;
    private final TvLimits limits;
    private AdbWire wire;

    AdbShell(AdbTvs adb, PairedTv tv, TvLimits limits) {
        this.adb = adb;
        this.tv = tv;
        this.limits = limits;
    }

    Output run(String command) throws TvError {
        return run(command, limits.adbCommandMs);
    }

    Output run(String command, long ms) throws TvError {
        String text = connected(open -> open.shell(command + "; echo " + STATUS + "$?", ms));
        int status = text.lastIndexOf(STATUS);
        return status < 0
            ? new Output(false, text)
            : new Output(text.substring(status + STATUS.length()).trim().equals("0"), text.substring(0, status));
    }

    /** {@code false}: the TV refused the file. */
    boolean push(byte[] content, String path) throws TvError {
        return connected(open -> open.push(content, path, limits.pushMs));
    }

    private <T> T connected(Work<T> work) throws TvError {
        adb.turn.lock();
        try {
            if (wire == null) {
                wire = adb.enter(tv);
            }
            try {
                return work.run(wire);
            } catch (TvError e) {
                close();
                throw e;
            }
        } finally {
            adb.turn.unlock();
        }
    }

    @Override
    public void close() {
        if (wire != null) {
            wire.close();
            wire = null;
        }
    }
}
