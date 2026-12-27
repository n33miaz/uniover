package br.uniover.app.climate;

import br.uniover.app.tv.core.UnitLimits;

/**
 * Every limit of the control of air conditioners, with its default. The page cannot change them. The attempts are the
 * connections and the deliveries of the Wi-Fi of the home, together.
 */
public final class ClimateLimits extends UnitLimits {

    public int greePort = 7000;
    /** How long a search listens after its question. */
    public int searchMs = 3_000;
    /** How long a unit has to answer one question. */
    public int answerMs = 2_500;
    /** How long Android and the person have to accept the network of the unit. */
    public long joinMs = 60_000;
}
