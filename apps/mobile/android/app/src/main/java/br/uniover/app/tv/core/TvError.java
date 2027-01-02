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
    /** The TV does not answer, and it never told its hardware address: no wake packet can be made for it. */
    public static final String NO_ADDRESS = "no_address";
    public static final String NOT_PAIRED = "not_paired";
    public static final String WRONG_CODE = "wrong_code";
    /** The code cannot be the one on the TV. Nothing was sent, and the pairing still waits for the right one. */
    public static final String CODE_MISMATCH = "code_mismatch";
    /** The TV found is not the one whose pairing is being renewed. Nothing was asked on its screen. */
    public static final String ANOTHER_TV = "another_tv";
    public static final String PAIR_CLOSED = "pair_closed";
    /** Somebody refused this phone on the screen of the TV. */
    public static final String REFUSED = "refused";
    /** The TV refused this phone too soon for a person to have answered: nothing was on its screen. */
    public static final String REFUSED_AT_ONCE = "refused_at_once";
    /** The question of the TV ended without anybody answering it. */
    public static final String NO_ANSWER = "no_answer";
    /** The TV is on the network and says that it is off: it asks nobody. */
    public static final String TV_OFF = "tv_off";
    public static final String RATE_LIMITED = "rate_limited";
    public static final String BUSY = "busy";
    public static final String HIDDEN = "hidden";
    public static final String CANCELLED = "cancelled";
    /** Too old to be useful: it was dropped and must not be sent by another path either. */
    public static final String EXPIRED = "expired";
    /** Some bytes may have reached the TV: nobody may repeat the command. */
    public static final String UNCERTAIN = "uncertain";
    /** The TV did not let this phone use its debugging port. Nothing was sent. */
    public static final String ADB_UNAUTHORIZED = "adb_unauthorized";
    /** The debugging port of the TV did not answer. Nothing was changed on the TV. */
    public static final String ADB_UNREACHABLE = "adb_unreachable";
    /** The TV has not told this phone which device it is. */
    public static final String NO_IDENTITY = "no_identity";
    /** The person typed too many codes that are not the one of the PC. Nothing was sealed. */
    public static final String CODE_REFUSED = "code_refused";
    public static final String TEXT_CHANGED = "text_changed";
    public static final String FAILED = "failed";

    public final String code;
    /** The device is on the network and nothing listens on that port. */
    public final boolean refused;
    /** Nothing answered in the time given: a device may be there and slow. */
    public final boolean silent;

    public TvError(String code) {
        this(code, false, false);
    }

    TvError(String code, boolean refused, boolean silent) {
        super(code, null, false, false);
        this.code = code;
        this.refused = refused;
        this.silent = silent;
    }
}
