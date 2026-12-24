package br.uniover.app.tv.core;

/** What the TV itself told: power {@code on}, {@code off} or {@code unknown}, app in front and volume in percent. */
public record TvState(String power, String app, Integer volume) {
    public static final TvState UNKNOWN = new TvState("unknown", null, null);
}
