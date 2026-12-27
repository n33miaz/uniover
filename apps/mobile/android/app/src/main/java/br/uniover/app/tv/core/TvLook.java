package br.uniover.app.tv.core;

/** What one question about the power of a TV, asked outside its session, brought back. */
public enum TvLook {
    ON,
    /** The TV answered that its screen is off. */
    STANDBY,
    /** Something answers at the address of the TV and does not tell the power. */
    ANSWERS,
    /** Nobody answered at the address. By itself it does not say that the TV is off. */
    SILENT,
    /** Nothing was learned: the family has no such question, or there was no network to ask it on. */
    NOTHING,
}
