package br.uniover.app.tv.core;

/** A pairing in course: the TV is showing a code or a question. */
public interface TvPairing extends AutoCloseable {
    enum Method {
        CODE,
        ALLOW,
        NONE,
    }

    Method method();

    /** Whether the code can be the one of the screen, as far as the phone can tell alone. Nothing is sent. */
    default boolean matches(String code) throws TvError {
        return true;
    }

    /** Ends with the code of the screen or, without one ({@code null}), waits for the person to accept on the TV. */
    PairedTv finish(String code) throws TvError;

    /** Gives up; a {@link #finish} still waiting ends. */
    @Override
    void close();
}
