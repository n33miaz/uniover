package br.uniover.app.schedule;

/** Every limit of the reminder of a rest, with its default. The page cannot change them. */
final class RestLimits {

    /** How far ahead the end of a rest may be. */
    long maxAheadMs = 30 * 60_000L;
    /** After this the end of the rest is no news: nothing is told. */
    long maxLateMs = 60_000;
}
