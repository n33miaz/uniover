package br.uniover.app.climate;

import br.uniover.app.tv.core.HomeUnits;

/** The refusals that only an air conditioner has; the others are the ones of {@link br.uniover.app.tv.core.TvError}. */
public final class ClimateCodes {

    public static final String UNKNOWN_UNIT = HomeUnits.UNKNOWN_UNIT;
    /** The unit answers a search and takes no command from the local network. */
    public static final String CLOUD_ONLY = "cloud_only";
    /** This Android cannot ask for the network of the unit: the person joins it in the settings. */
    public static final String JOIN_BY_HAND = "join_by_hand";
    /** The person refused the network of the unit, or none was there in time. */
    public static final String JOIN_REFUSED = "join_refused";

    private ClimateCodes() {}
}
