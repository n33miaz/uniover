package br.uniover.app.climate;

import java.util.List;

/** The whole state of a unit, in the words of the site and in degrees Celsius. {@code null}: the unit does not tell it. */
public record ClimateState(boolean power, String mode, Integer target, Integer current, String fan) {

    public static final List<String> MODES = List.of("cool", "heat", "dry", "fan", "auto");
    public static final List<String> FANS = List.of("auto", "low", "medium", "high");

    /** What the unit accepts. An empty list: it has no such setting. */
    public record Can(List<String> modes, List<String> fan, int min, int max, int step) {}

    /** What was read at once. */
    public record Reading(ClimateState state, Can can) {}
}
