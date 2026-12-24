package br.uniover.app.tv.core;

import java.util.function.IntFunction;

/**
 * What a person asks of TV Livre. {@code config} writes the checked settings with the revision it is given; {@code revision}
 * is the last one the page knows. {@code install}: sleeping may install the app first.
 */
public record LivreRequest(
    Action action,
    IntFunction<String> config,
    int revision,
    byte[] photo,
    boolean disableFactory,
    boolean uninstall,
    boolean install,
    Integer minutes
) {
    public static final int SLEEP_MAX_MINUTES = 720;

    /** The names are the ones of the agent contract ({@code tv.livre.v1}). */
    public enum Action {
        STATUS("status"),
        INSTALL("install"),
        SET_HOME("set-home"),
        RESTORE("restore"),
        APPLY("apply"),
        SLEEP("sleep");

        final String label;

        Action(String label) {
            this.label = label;
        }

        static Action of(String label) {
            for (Action action : values()) {
                if (action.label.equals(label)) {
                    return action;
                }
            }
            return null;
        }
    }

    /** With nothing but the action; going back to the original uninstalls, as in the agent. */
    public static LivreRequest of(Action action) {
        return new LivreRequest(action, null, 0, null, false, true, false, null);
    }
}
