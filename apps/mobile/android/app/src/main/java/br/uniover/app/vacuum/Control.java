package br.uniover.app.vacuum;

import java.util.List;

/**
 * One line of the description of a robot, as the {@code controls} of an air conditioner. {@code kind}: {@code switch},
 * {@code choice}, {@code info} (only read) or {@code action} (only done, without a value). A {@code null} value: the robot does
 * not tell it. {@code options}: the words that the value may be; empty when it is not a word.
 */
public record Control(String id, String kind, String place, String label, Object value, List<Option> options, String unit) {

    public static final String SWITCH = "switch";
    public static final String CHOICE = "choice";
    public static final String INFO = "info";
    public static final String ACTION = "action";

    public record Option(String id, String label) {}
}
