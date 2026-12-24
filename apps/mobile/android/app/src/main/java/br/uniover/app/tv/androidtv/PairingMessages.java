package br.uniover.app.tv.androidtv;

/** The messages the phone sends on the pairing port. */
final class PairingMessages {

    static final int OK = 200;
    static final int BAD_SECRET = 402;
    private static final int HEXADECIMAL = 3;
    private static final int INPUT = 1;
    private static final int CODE_LENGTH = 6;

    private PairingMessages() {}

    private static Proto.Builder envelope() {
        return new Proto.Builder().number(1, 2).number(2, OK);
    }

    private static Proto.Builder encoding() {
        return new Proto.Builder().number(1, HEXADECIMAL).number(2, CODE_LENGTH);
    }

    static Proto.Builder request(String clientName) {
        return envelope().message(10, new Proto.Builder().text(1, "atvremote").text(2, clientName));
    }

    static Proto.Builder options() {
        return envelope().message(20, new Proto.Builder().message(1, encoding()).number(3, INPUT));
    }

    static Proto.Builder configuration() {
        return envelope().message(30, new Proto.Builder().message(1, encoding()).number(2, INPUT));
    }

    static Proto.Builder secret(byte[] secret) {
        return envelope().message(40, new Proto.Builder().bytes(1, secret));
    }
}
