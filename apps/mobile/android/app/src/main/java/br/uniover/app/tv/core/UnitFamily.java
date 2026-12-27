package br.uniover.app.tv.core;

import java.net.InetAddress;
import java.util.Map;

/**
 * What the families of air conditioners and of robot vacuums have in common. A connected unit is kept as the app keeps a TV:
 * an address, and in {@code data} what the family needs to talk to it.
 */
public interface UnitFamily {
    interface Search {
        /** {@code identity} is only what the unit says of itself. {@code false} ends the search. */
        boolean found(String name, String identity, InetAddress address);

        /** {@code data}: what else the unit says that its family needs to connect it. */
        default boolean found(String name, String identity, InetAddress address, Map<String, String> data) {
            return found(name, identity, address);
        }
    }

    /** The kind the page knows it by. */
    String id();

    /** Reports the units of the present network until its time ends. */
    void search(Search search) throws TvError;

    /** Whether the device at this address is this unit, by what only the two of them know. */
    boolean proves(PairedTv unit, InetAddress address);

    /** The same for every phone. It does not leave the app: see {@link TvIdentity}. */
    String identity(PairedTv unit);

    default void forget(PairedTv unit) {}
}
