package br.uniover.app.schedule;

/** A turning off with its time: one that waits ({@link #PENDING}, {@link #SENDING}) or how the last one ended. */
record Timer(String tv, long dueAt, String state) {

    static final String PENDING = "pending";
    /** Kept before the first byte: a process that ends here leaves a command nobody may repeat. */
    static final String SENDING = "sending";

    static final String OFF = "off";
    static final String ALREADY_OFF = "already_off";
    static final String UNCERTAIN = "uncertain";
    static final String MISSED = "missed";
    static final String FAILED = "failed";

    Timer as(String next) {
        return new Timer(tv, dueAt, next);
    }

    boolean waits() {
        return PENDING.equals(state) || SENDING.equals(state);
    }

    @Override
    public String toString() {
        return "Timer[" + state + "]";
    }
}
