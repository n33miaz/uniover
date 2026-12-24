package br.uniover.app.phone;

/** Why the app refused, as one of a closed list of codes. It never carries what the page sent. */
final class PhoneError extends Exception {

    /** The bridge is open to any origin. */
    static final String ORIGIN = "origin";
    static final String INVALID = "invalid";
    static final String TOO_LARGE = "too_large";
    /** A share sheet is already open. */
    static final String BUSY = "busy";
    /** The person closed the share sheet. */
    static final String CANCELLED = "cancelled";
    /** The clipboard is read once per tap, right after it. */
    static final String NO_TAP = "no_tap";
    /** Android did not do it now. */
    static final String UNAVAILABLE = "unavailable";
    static final String UNSUPPORTED = "unsupported";

    final String code;

    PhoneError(String code) {
        super(code);
        this.code = code;
    }
}
