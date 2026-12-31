package br.uniover.app.tv.core;

import java.util.List;

/**
 * An open session with a TV, used by one thread at a time. A command that fails before its first byte throws
 * {@link TvError#UNREACHABLE}; after it, {@link TvError#UNCERTAIN}.
 */
public interface TvLink extends AutoCloseable {
    enum Direction {
        SHORT,
        START_LONG,
        END_LONG,
    }

    interface Listener {
        void onState(TvState state);

        /** The TV or the network ended the session; {@code why} is {@code null} when nothing explains it. */
        void onClosed(TvError why);
    }

    /** The TV with what this session taught about it. */
    PairedTv tv();

    boolean isOpen();

    /** The TV is in the list and this is the session in use: what the link reads by itself may start, aside. */
    default void kept() {}

    default void key(String key, Direction direction) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    /** The field in focus becomes {@code text}; empty erases what this phone typed. */
    default void text(String text) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    default void launch(String link) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    default void launchApp(String app) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    default List<TvApp> apps() throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    /** The app list has a way of its own, so reading it does not hold the commands of this session. */
    default boolean listsAppsAside() {
        return false;
    }

    /** Asks the TV, by its debugging port, to accept this phone. Runs beside the commands until the person answers. */
    default void askAdb(TvQuestion question) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    default void openSettings(String screen) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    /** The inputs have a way of their own, so reading and changing them does not hold the commands of this session. */
    default boolean listsInputsAside() {
        return false;
    }

    /** Only what the TV says it has. */
    default TvInput.Listed inputs() throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    /** Changes to an input of the list the TV gives now. */
    default void selectInput(String input) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    /**
     * Presses the button once at most, and only when the TV says that it is off. Does not wait for the TV. The button is
     * never pressed after {@code left}.
     */
    default void powerOn(TimeLeft left) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    default void powerOn() throws TvError {
        powerOn(TimeLeft.NO_LIMIT);
    }

    /** {@code off}, {@code already_off} or {@code sent} (delivered, not confirmed). Presses the button once at most. */
    default String powerOff() throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    @Override
    void close();
}
