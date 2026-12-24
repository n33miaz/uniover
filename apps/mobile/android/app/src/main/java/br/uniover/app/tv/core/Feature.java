package br.uniover.app.tv.core;

/** What a family can do, by the name the page reads. */
public enum Feature {
    KEY("key"),
    TEXT("text"),
    LAUNCH("launch"),
    APPS("apps"),
    SETTINGS("settings"),
    INPUTS("inputs"),
    POWER_OFF("powerOff"),
    WAKE("wake");

    public final String label;

    Feature(String label) {
        this.label = label;
    }
}
