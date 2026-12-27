package br.uniover.app.climate;

import br.uniover.app.climate.ClimateState.Reading;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import java.net.InetAddress;

/**
 * One way of talking to an air conditioner. A connected unit is kept as the app keeps a TV: an address, and in {@code data}
 * what the family needs to talk to it.
 */
public interface ClimateFamily {
    interface Search {
        /** {@code identity} is only what the unit says of itself. {@code false} ends the search. */
        boolean found(String name, String identity, InetAddress address);
    }

    /** The kind the page knows it by. */
    String id();

    /** Reports the units of the present network until its time ends. */
    void search(Search search) throws TvError;

    /** Asks the unit for what is needed to control it. The answer has no id yet. */
    PairedTv connect(InetAddress address) throws TvError;

    /** Whether the device at this address is this unit, by what only the two of them know. */
    boolean proves(PairedTv unit, InetAddress address);

    /** The same for every phone. It does not leave the app: see {@link br.uniover.app.tv.core.TvIdentity}. */
    String identity(PairedTv unit);

    Reading read(PairedTv unit) throws TvError;

    /**
     * Sends the whole state once and reads it back. {@link TvError#UNREACHABLE}: nothing was sent.
     * {@link TvError#UNCERTAIN}: it was, and the unit did not confirm it.
     */
    Reading apply(PairedTv unit, ClimateState wanted) throws TvError;

    default void forget(PairedTv unit) {}
}
