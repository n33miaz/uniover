package br.uniover.app.tv.roku;

import android.app.Activity;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.Feature;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PortSweep;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamily;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvLook;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvSearch;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;
import java.util.function.Supplier;

/** Roku by its External Control Protocol: short HTTP requests, without a pairing. The serial number says which one it is. */
public final class RokuFamily implements TvFamily {

    static final String ID = "roku";
    /** The entry that identifies a TV: the app joins two pairings with the same one. */
    private static final String SERIAL = PairedTv.CERTIFICATE;

    private final Dialer dialer;
    private final TvLimits limits;
    private final RokuOptions options;
    private final Runnable help;
    /** Outlives a session: the field on the TV still has what was typed. */
    private final Map<String, RokuText> texts = new ConcurrentHashMap<>();
    /** The TVs whose refusal was already explained. The page opens a session by itself, so it is not said each time. */
    private final Set<String> explained = ConcurrentHashMap.newKeySet();

    public static RokuFamily create(Dialer dialer, TvLimits limits, Supplier<? extends Activity> screen) {
        return new RokuFamily(dialer, limits, RokuOptions.DEFAULT, new RokuHelp(screen));
    }

    /** {@code help} shows where the Roku enables the control by apps. */
    RokuFamily(Dialer dialer, TvLimits limits, RokuOptions options, Runnable help) {
        this.dialer = dialer;
        this.limits = limits;
        this.options = options;
        this.help = help;
    }

    @Override
    public String id() {
        return ID;
    }

    @Override
    public Set<Feature> features() {
        return Set.of(Feature.KEY, Feature.TEXT, Feature.LAUNCH, Feature.APPS, Feature.INPUTS, Feature.WAKE);
    }

    @Override
    public void discover(TvSearch search) {
        PortSweep.run(dialer, options.port(), limits, named(search));
    }

    /** Passes on only what says that it is a Roku, with the name it has. */
    TvSearch named(TvSearch search) {
        return new TvSearch() {
            @Override
            public boolean stopped() {
                return search.stopped();
            }

            @Override
            public TimeLeft left() {
                return search.left();
            }

            @Override
            public void found(String name, InetAddress address) {
                try {
                    search.found(RokuInfo.read(http(address).within(search.left())).name(), address);
                } catch (TvError e) {
                    // Another service on the same port.
                }
            }
        };
    }

    @Override
    public TvPairing pair(InetAddress address) throws TvError {
        return pair(address, null);
    }

    @Override
    public TvPairing pair(InetAddress address, PairedTv renewed) throws TvError {
        RokuInfo info = RokuInfo.read(http(address));
        String known = renewed == null ? null : identity(renewed);
        if (known != null && info.serial() != null && !known.equals(info.serial())) {
            throw new TvError(TvError.ANOTHER_TV);
        }
        if (info.blocked()) {
            help.run();
            throw new TvError(TvError.NOT_PAIRED);
        }
        if (info.serial() == null) {
            throw new TvError(TvError.FAILED);
        }
        Map<String, String> data = Map.of(SERIAL, info.serial());
        PairedTv tv = new PairedTv(null, ID, info.name(), address.getHostAddress(), info.mac(), data);
        return new TvPairing() {
            @Override
            public Method method() {
                return Method.NONE;
            }

            @Override
            public PairedTv finish(String code) {
                return tv;
            }

            @Override
            public void close() {}
        };
    }

    @Override
    public TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) throws TvError {
        String serial = tv.data().get(SERIAL);
        if (serial == null) {
            throw new TvError(TvError.NOT_PAIRED);
        }
        RokuHttp http;
        try {
            http = http(InetAddress.getByName(tv.address()));
        } catch (UnknownHostException e) {
            throw new TvError(TvError.FAILED);
        }
        // Two questions at once: the first key does not wait for one answer after the other.
        RokuHttp opening = http.within(left);
        FutureTask<String> front = new FutureTask<>(() -> RokuLink.activeApp(opening, limits.appMax));
        Thread asking = new Thread(front, "tv-roku-app");
        asking.setDaemon(true);
        asking.start();
        RokuInfo info = RokuInfo.read(opening);
        boolean another = info.serial() != null && !info.serial().equals(serial);
        if (info.blocked() && !another) {
            explain(tv);
        }
        if (info.blocked() || !serial.equals(info.serial())) {
            throw new TvError(TvError.NOT_PAIRED);
        }
        explained.remove(tv.id());
        RokuText text = texts.computeIfAbsent(tv.id(), id -> new RokuText(limits.textIdleMs, System::currentTimeMillis));
        String app = told(front);
        // A TV paired before the app kept its address, or that changed from the Wi-Fi to the cable, tells it here.
        PairedTv now = info.mac() == null || info.mac().equals(tv.mac()) ? tv : tv.withMac(info.mac());
        return new RokuLink(http, now, info, options, limits.appMax, text, () -> explain(tv), listener, app);
    }

    private static String told(Future<String> front) throws TvError {
        try {
            return front.get();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new TvError(TvError.UNREACHABLE);
        } catch (ExecutionException e) {
            return null;
        }
    }

    @Override
    public boolean mayHaveMoved(PairedTv tv) {
        return mayHaveMoved(tv, TimeLeft.NO_LIMIT);
    }

    @Override
    public boolean mayHaveMoved(PairedTv tv, TimeLeft left) {
        return TvFamily.isGone(dialer, tv, options.port(), limits, left) || isAnotherAt(tv, left);
    }

    /** Its address went to another Roku. */
    @Override
    public boolean isAnotherAt(PairedTv tv, TimeLeft left) {
        String known = identity(tv);
        if (known == null) {
            return false;
        }
        try {
            String serial = RokuInfo.read(http(InetAddress.getByName(tv.address())).within(left)).serial();
            return serial != null && !serial.equals(known);
        } catch (TvError | UnknownHostException e) {
            return false;
        }
    }

    /** There is no lasting connection to tell anything. */
    @Override
    public boolean asksPower() {
        return true;
    }

    @Override
    public TvLook look(PairedTv tv, TimeLeft left) {
        RokuInfo info;
        try {
            info = RokuInfo.read(http(InetAddress.getByName(tv.address())).within(left));
        } catch (TvError e) {
            return TvFamily.knock(dialer, tv, options.port(), limits, left);
        } catch (UnknownHostException e) {
            return TvLook.NOTHING;
        }
        boolean another = info.serial() != null && !info.serial().equals(tv.data().get(SERIAL));
        return another ? TvLook.NOTHING : info.power();
    }

    @Override
    public boolean proves(PairedTv tv, InetAddress address) {
        return proves(tv, address, TimeLeft.NO_LIMIT);
    }

    @Override
    public boolean proves(PairedTv tv, InetAddress address, TimeLeft left) {
        try {
            String serial = RokuInfo.read(http(address).within(left)).serial();
            return serial != null && serial.equals(tv.data().get(SERIAL));
        } catch (TvError e) {
            return false;
        }
    }

    @Override
    public String identity(PairedTv tv) {
        return tv.data().get(SERIAL);
    }

    @Override
    public void forget(PairedTv tv) {
        texts.remove(tv.id());
        explained.remove(tv.id());
    }

    private void explain(PairedTv tv) {
        if (explained.add(tv.id())) {
            help.run();
        }
    }

    private RokuHttp http(InetAddress address) {
        return new RokuHttp(dialer, address, options);
    }
}
