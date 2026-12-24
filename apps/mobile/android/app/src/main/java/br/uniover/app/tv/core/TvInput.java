package br.uniover.app.tv.core;

import java.util.List;

/**
 * An input the TV says it has. {@code kind}: {@code hdmi}, {@code av}, {@code antenna} or {@code other}, as in the agent
 * contract. {@code number} and {@code name} (the one the TV gives, never written to a log) may be {@code null}.
 */
public record TvInput(String id, String kind, Integer number, String name) {

    public static final int MAX = 32;
    public static final int NAME_MAX = 60;

    /** What the TV listed, and the id of the one on the screen, or {@code null} when the TV does not tell it. */
    public record Listed(List<TvInput> inputs, String current) {

        /** Nothing goes to the TV for an id outside its list. */
        public TvInput find(String id) throws TvError {
            for (TvInput input : inputs) {
                if (input.id().equals(id)) {
                    return input;
                }
            }
            throw new TvError(TvError.INVALID);
        }
    }
}
