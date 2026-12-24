package br.uniover.app.tv.core;

/** The long tasks a person starts on a TV: a fixed set of steps each, one task at a time for each TV. */
public interface TvTools {
    /** {@code closeApps}: the person allowed this TV to have its background apps closed; otherwise only memory is asked back. */
    CleanupReport cleanup(PairedTv tv, boolean closeApps) throws TvError;

    LivreState livre(PairedTv tv, LivreRequest request) throws TvError;
}
