package br.uniover.app.tv.core;

/** Why a TV command did not go through. The message is only the code: no address, name, code or text is ever in it. */
public final class TvError extends Exception {

    public static final String ORIGIN = "origin";
    public static final String INVALID = "invalid";
    public static final String UNKNOWN_TV = "unknown_tv";
    public static final String NOT_FOUND = "not_found";
    public static final String UNSUPPORTED = "unsupported";
    public static final String PERMISSION = "permission";
    public static final String NO_NETWORK = "no_network";
    public static final String UNREACHABLE = "unreachable";
    public static final String NOT_PAIRED = "not_paired";
    public static final String WRONG_CODE = "wrong_code";
    public static final String PAIR_CLOSED = "pair_closed";
    public static final String RATE_LIMITED = "rate_limited";
    public static final String BUSY = "busy";
    public static final String HIDDEN = "hidden";
    public static final String CANCELLED = "cancelled";
    /** Too old to be useful: it was dropped and must not be sent by another path either. */
    public static final String EXPIRED = "expired";
    /** Some bytes may have reached the TV: nobody may repeat the command. */
    public static final String UNCERTAIN = "uncertain";
    public static final String TEXT_CHANGED = "text_changed";
    public static final String FAILED = "failed";

    public final String code;

    public TvError(String code) {
        super(code, null, false, false);
        this.code = code;
    }
}
