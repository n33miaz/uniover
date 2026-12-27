package br.uniover.app.vacuum;

/** The refusal that only a robot vacuum has; the others are the ones of {@link br.uniover.app.tv.core.TvError}. */
public final class VacuumCodes {

    /** The app has no profile for this product, or does not speak this version of its protocol. Nothing was sent. */
    public static final String NOT_KNOWN = "not_known";

    private VacuumCodes() {}
}
