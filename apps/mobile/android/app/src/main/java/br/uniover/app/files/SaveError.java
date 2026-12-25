package br.uniover.app.files;

/** Why a save in pieces ended, as one of a closed list of codes. It never carries what the page sent. */
public final class SaveError extends Exception {

    /** The bridge is open to any origin. */
    public static final String ORIGIN = "origin";
    public static final String INVALID = "invalid";
    /** The file, or one piece of it, is above the limit. */
    public static final String TOO_LARGE = "too_large";
    /** Another save is on the way. */
    public static final String BUSY = "busy";
    /** The pieces do not make the declared file: an unknown save, a piece out of order, more bytes or fewer. */
    public static final String BROKEN = "broken";
    /** The phone has no room for the file. */
    public static final String FULL = "full";
    /** Android did not write it. */
    public static final String FAILED = "failed";

    public final String code;

    public SaveError(String code) {
        super(code);
        this.code = code;
    }
}
