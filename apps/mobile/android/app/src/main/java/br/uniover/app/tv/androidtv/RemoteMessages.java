package br.uniover.app.tv.androidtv;

import br.uniover.app.tv.core.TvLink;

/** The messages the phone sends on the remote port. */
final class RemoteMessages {

    /** Ping, keys, text field, power, volume and links: what the agent also asks for. */
    static final int FEATURES = 1 | 2 | 4 | 32 | 64 | 512;

    private RemoteMessages() {}

    static Proto.Builder configure(int features) {
        Proto.Builder device = new Proto.Builder().number(3, 1).text(4, "1").text(5, "atvremote").text(6, "1.0.0");
        return new Proto.Builder().message(1, new Proto.Builder().number(1, features).message(2, device));
    }

    static Proto.Builder active(int features) {
        return new Proto.Builder().message(2, new Proto.Builder().number(1, features));
    }

    static Proto.Builder pong(int value) {
        return new Proto.Builder().message(9, new Proto.Builder().number(1, value));
    }

    static Proto.Builder key(int code, TvLink.Direction direction) {
        int how = switch (direction) {
            case START_LONG -> 1;
            case END_LONG -> 2;
            case SHORT -> 3;
        };
        return new Proto.Builder().message(10, new Proto.Builder().number(1, code).number(2, how));
    }

    /** The TV inserts {@code text} in the field in focus, which it knows by the two counters it sent last. */
    static Proto.Builder text(String text, int imeCounter, int fieldCounter) {
        int end = text.codePointCount(0, text.length()) - 1;
        Proto.Builder value = new Proto.Builder().number(1, end).number(2, end).text(3, text);
        Proto.Builder edit = new Proto.Builder().number(1, 1).message(2, value);
        return new Proto.Builder().message(
            21,
            new Proto.Builder().number(1, imeCounter).number(2, fieldCounter).message(3, edit)
        );
    }

    static Proto.Builder link(String link) {
        return new Proto.Builder().message(90, new Proto.Builder().text(1, link));
    }
}
