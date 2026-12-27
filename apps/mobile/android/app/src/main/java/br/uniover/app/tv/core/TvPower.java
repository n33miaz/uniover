package br.uniover.app.tv.core;

/**
 * What is known of the power of one TV, from what it tells by its session and from the questions asked beside it. It says
 * {@link State#OFF} only of a TV that spoke on this same network and then stayed silent for long enough. The lane of the TV
 * guards it.
 */
final class TvPower {

    enum State {
        ON,
        /** The screen is off and the TV still answers. */
        STANDBY,
        /** The TV left the network: a deep standby or no electricity, which nobody on the network can tell apart. */
        OFF,
        UNKNOWN,
    }

    private final TvLimits limits;
    private State state = State.UNKNOWN;
    /** The TV spoke since the phone is on this network: before that, its silence may be of another place. */
    private boolean heard;
    /** Its last word was that the screen is off, so leaving the network is what comes next. */
    private boolean goingOff;
    private int silences;
    private Long silentSince;
    /** The questions are numbered. Something newer than them settles all those asked until then. */
    private int asked;
    private int settled;

    TvPower(TvLimits limits) {
        this.limits = limits;
    }

    State state() {
        return state;
    }

    /** As the page knows it: {@code on}, {@code off} or {@code unknown}. */
    String power() {
        return switch (state) {
            case ON -> "on";
            case STANDBY, OFF -> "off";
            case UNKNOWN -> "unknown";
        };
    }

    /** {@link TvStatus#mode}. */
    String mode() {
        return switch (state) {
            case STANDBY -> "standby";
            case OFF -> "off";
            case ON, UNKNOWN -> null;
        };
    }

    /** A TV that spoke is silent, and it is too soon to say that it is off. */
    boolean silent() {
        return silentSince != null && state != State.OFF;
    }

    /** The number to give back with the answer. */
    int ask() {
        return ++asked;
    }

    /** An answer that something newer already settled is ignored. */
    void answered(int question, TvLook look, long now) {
        if (question <= settled) {
            return;
        }
        settled = question;
        switch (look) {
            case ON -> spoke(State.ON);
            case STANDBY -> spoke(State.STANDBY);
            case SILENT -> silence(now);
            case ANSWERS, NOTHING -> become(State.UNKNOWN);
        }
    }

    /** What the session says by itself: {@code on} or {@code off}. Anything else changes nothing. */
    void told(String power) {
        if ("on".equals(power) || "off".equals(power)) {
            settled = asked;
            spoke("on".equals(power) ? State.ON : State.STANDBY);
        }
    }

    /** The TV accepted a session, which still has to tell the power. */
    void opened() {
        leave();
        heard = true;
    }

    /** The session ended without this phone asking. A TV that had said it was going off keeps its word. */
    void lost() {
        settled = asked;
        if (state == State.ON) {
            state = State.UNKNOWN;
        }
    }

    /** Nobody follows this TV any more. */
    void leave() {
        settled = asked;
        become(State.UNKNOWN);
    }

    void networkChanged() {
        leave();
        heard = false;
    }

    private void spoke(State now) {
        become(now);
        heard = true;
    }

    private void become(State now) {
        state = now;
        goingOff = now == State.STANDBY;
        silences = 0;
        silentSince = null;
    }

    private void silence(long now) {
        if (state == State.ON) {
            state = State.UNKNOWN;
        }
        if (!heard) {
            return;
        }
        silences++;
        silentSince = silentSince == null ? Long.valueOf(now) : silentSince;
        long enough = goingOff ? limits.offAfterStandbyMs : limits.offAfterOnMs;
        if (silences >= limits.offSilences && now - silentSince >= enough) {
            state = State.OFF;
        }
    }
}
