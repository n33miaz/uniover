package br.uniover.app.climate;

/** Every limit of the control of air conditioners, with its default. The page cannot change them. */
public final class ClimateLimits {

    public int greePort = 7000;
    /** How long a search listens after its question. */
    public int searchMs = 3_000;
    public long searchGapMs = 3_000;
    public int foundMax = 32;
    public long foundTtlMs = 5 * 60_000;
    /** How long a unit has to answer one question. */
    public int answerMs = 2_500;
    /** Connections and deliveries of the Wi-Fi of the home, together. */
    public int attempts = 10;
    public long attemptWindowMs = 10 * 60_000;
    /** How long Android and the person have to accept the network of the unit. */
    public long joinMs = 60_000;
}
