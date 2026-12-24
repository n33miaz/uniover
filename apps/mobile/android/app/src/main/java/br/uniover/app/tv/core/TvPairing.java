package br.uniover.app.tv.core;

/** A pairing in course: the TV is showing a code or a question. */
public interface TvPairing extends AutoCloseable {
    enum Method {
        CODE,
        ALLOW,
        NONE,
    }

    Method method();

    /** Ends with the code of the screen or, without one ({@code null}), waits for the person to accept on the TV. */
    PairedTv finish(String code) throws TvError;

    /** Gives up; a {@link #finish} still waiting ends. */
    @Override
    void close();
}
