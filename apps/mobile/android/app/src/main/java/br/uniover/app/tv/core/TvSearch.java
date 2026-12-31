package br.uniover.app.tv.core;

import java.net.InetAddress;

/** One search asked by the person. A family reports what it sees and returns when {@link #stopped()}. */
public interface TvSearch {
    boolean stopped();

    /** {@code name} may be {@code null}. An address outside the rules is ignored. */
    void found(String name, InetAddress address);

    /** The time of who waits for this search. Its questions to a device end with it. */
    default TimeLeft left() {
        return TimeLeft.NO_LIMIT;
    }
}
