package br.uniover.app.climate;

import br.uniover.app.climate.ClimateState.Reading;
import br.uniover.app.climate.gree.GreeSetup;
import br.uniover.app.tv.core.FoundTv;
import br.uniover.app.tv.core.HomeUnits;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import java.net.InetAddress;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.function.LongSupplier;

/** The air conditioners of the last search and the ones this phone connected. */
final class ClimateUnits extends HomeUnits {

    /** One delivery of the Wi-Fi of the home at a time. No id of the page equals this. */
    private static final Object WIFI = new Object();

    private interface Work {
        Reading on(PairedTv unit) throws TvError;
    }

    private final ClimateFamily family;
    private final GreeSetup setup;

    ClimateUnits(
        ClimateFamily family,
        GreeSetup setup,
        PairedTvs units,
        NetworkAccess network,
        ClimateLimits limits,
        LongSupplier clock
    ) {
        super(family, units, network, limits, clock);
        this.family = family;
        this.setup = setup;
    }

    // --- search and connection ----------------------------------------------------------------------

    CompletableFuture<List<FoundTv>> search() {
        return search((id, unit) -> new FoundTv(id, family.id(), unit.name()));
    }

    CompletableFuture<PairedTv> connect(String foundId) {
        return connect(foundId, found -> family.connect(found.address()));
    }

    /** Tells a unit that is not on the Wi-Fi yet which one is the one of the home. */
    CompletableFuture<Void> sendWifi(String wifi, String password) {
        return alone(WIFI, () -> {
            shown();
            attempt();
            setup.send(wifi, password);
            return null;
        });
    }

    // --- the units of this phone --------------------------------------------------------------------

    CompletableFuture<Reading> read(String id) {
        return reach(id, family::read);
    }

    CompletableFuture<Reading> apply(String id, ClimateState wanted) {
        return reach(id, unit -> family.apply(unit, wanted));
    }

    /**
     * A unit that did not answer at its address may have another one. {@link TvError#UNREACHABLE} says that nothing was sent,
     * so what was asked still goes only once.
     */
    private CompletableFuture<Reading> reach(String id, Work work) {
        return alone(id, () -> {
            PairedTv unit = unit(id);
            present();
            try {
                return work.on(unit);
            } catch (TvError e) {
                if (!TvError.UNREACHABLE.equals(e.code)) {
                    throw e;
                }
            }
            String address = find(unit).getHostAddress();
            change(id, kept -> kept.withAddress(address));
            return work.on(unit.withAddress(address));
        });
    }

    private InetAddress find(PairedTv unit) throws TvError {
        Seen found = lookFor(unit);
        if (found == null) {
            throw new TvError(TvError.UNREACHABLE);
        }
        if (!family.proves(unit, found.address())) {
            // It is there with another key, as after a reset: connecting asks for the new one.
            throw new TvError(TvError.NOT_PAIRED);
        }
        return found.address();
    }

    /** The page that asked is gone. */
    @Override
    public void cancelPending() {
        setup.cancel();
    }
}
