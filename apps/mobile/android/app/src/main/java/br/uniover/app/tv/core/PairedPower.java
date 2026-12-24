package br.uniover.app.tv.core;

import android.content.Context;

/**
 * Turns a paired TV off without the page, by a session of its own. It uses the same families as the page, so a button
 * pressed a moment ago by one of them is known to the other.
 */
public final class PairedPower {

    /** Runs with the session open, right before the button; if it throws, nothing is sent. */
    public interface Before {
        void run() throws TvError;
    }

    private static final TvLink.Listener NOBODY = new TvLink.Listener() {
        @Override
        public void onState(TvState state) {}

        @Override
        public void onClosed(TvError why) {}
    };

    private final TvFamilies families;
    private final PairedTvs tvs;
    private final NetworkAccess network;

    public static PairedPower of(Context context) {
        TvStack stack = TvStack.of(context);
        return new PairedPower(stack.families, stack.tvs, stack.network);
    }

    public PairedPower(TvFamilies families, PairedTvs tvs, NetworkAccess network) {
        this.families = families;
        this.tvs = tvs;
        this.network = network;
    }

    /** {@link TvError#UNKNOWN_TV}, or {@link TvError#UNSUPPORTED} when its family does not turn off. */
    public void check(String id) throws TvError {
        if (!families.get(known(id).family()).features().contains(Feature.POWER_OFF)) {
            throw new TvError(TvError.UNSUPPORTED);
        }
    }

    /** {@code null} when there is none to show. */
    public String name(String id) {
        try {
            return known(id).name();
        } catch (TvError e) {
            return null;
        }
    }

    /** One try, with the outcomes and the errors of {@link TvLink#powerOff}. */
    public String off(String id, Before before) throws TvError {
        PairedTv tv = known(id);
        TvFamily family = families.get(tv.family());
        if (network.current() == null) {
            throw new TvError(TvError.NO_NETWORK);
        }
        try (TvLink link = family.open(tv, NOBODY)) {
            if (!link.tv().equals(tv)) {
                tvs.change(id, now -> link.tv());
            }
            before.run();
            return link.powerOff();
        }
    }

    private PairedTv known(String id) throws TvError {
        PairedTv tv = id == null ? null : tvs.get(id);
        if (tv == null) {
            throw new TvError(TvError.UNKNOWN_TV);
        }
        return tv;
    }
}
