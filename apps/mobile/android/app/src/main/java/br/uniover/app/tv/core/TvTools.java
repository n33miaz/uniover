package br.uniover.app.tv.core;

/** The long tasks of a TV: a fixed set of steps each, one task at a time for each TV. */
public interface TvTools {
    /** {@code closeApps}: the person allowed this TV to have its background apps closed; otherwise only memory is asked back. */
    CleanupReport cleanup(PairedTv tv, boolean closeApps) throws TvError;

    /**
     * The one the phone does by itself: with less than {@code belowMb} free, only asks the open apps but {@code front} for
     * memory back.
     */
    CleanupReport cleanupLight(PairedTv tv, int belowMb, String front) throws TvError;

    LivreState livre(PairedTv tv, LivreRequest request) throws TvError;
}
