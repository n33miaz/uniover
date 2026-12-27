package br.uniover.app.tv.core;

/** The limits of {@link HomeUnits}, with their defaults. The page cannot change them. */
public class UnitLimits {

    public long searchGapMs = 3_000;
    public int foundMax = 32;
    public long foundTtlMs = 5 * 60_000;
    /** Connections, and whatever else a family counts with them. */
    public int attempts = 10;
    public long attemptWindowMs = 10 * 60_000;
}
