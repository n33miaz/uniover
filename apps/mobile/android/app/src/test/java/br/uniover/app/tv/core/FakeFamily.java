package br.uniover.app.tv.core;

import java.net.InetAddress;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

/** A family with no network: the test decides what is found, how a TV accepts the phone and what each command does. */
public class FakeFamily implements TvFamily {

    public final List<String> sent = Collections.synchronizedList(new ArrayList<>());
    public final List<FakeLink> links = Collections.synchronizedList(new ArrayList<>());
    public volatile TvPairing.Method method = TvPairing.Method.CODE;
    public volatile TvError openError;
    /** How many times a session was asked for, whatever came of it. */
    public final AtomicInteger openings = new AtomicInteger();
    public volatile TvError keyError;
    public volatile CountDownLatch gate = new CountDownLatch(0);
    public volatile CountDownLatch openGate = new CountDownLatch(0);
    /** {@code null}: this family has nothing to ask the TV. */
    public volatile String adb;
    /** The person answers the notice of the TV; until then the request waits. */
    public volatile CountDownLatch adbGate = new CountDownLatch(0);
    public volatile TvError adbError;
    /** The app list has a way of its own and waits for {@link #gate}. */
    public volatile boolean appsAside;
    /** {@code null}: this TV has no app list. */
    public volatile List<TvApp> apps;
    /** {@code null}: this family does not list them. */
    volatile TvInput.Listed inputs;
    public volatile String certificate = "c1";
    public volatile int pairings;
    /** The TV found says that it is not the one whose pairing is renewed. */
    volatile boolean another;
    public volatile int pairingsClosed;
    public volatile String address = "192.168.40.50";
    /** What the search still does after it found the TV. */
    volatile Consumer<TvSearch> then = search -> {};

    @Override
    public String id() {
        return "android";
    }

    @Override
    public String adb(PairedTv tv) {
        return adb;
    }

    @Override
    public String identity(PairedTv tv) {
        return tv.data().get(PairedTv.CERTIFICATE);
    }

    @Override
    public boolean proves(PairedTv tv, InetAddress address) {
        return certificate.equals(identity(tv));
    }

    @Override
    public boolean isApp(String id) {
        return !id.contains(";");
    }

    @Override
    public Set<Feature> features() {
        return Set.of(Feature.KEY, Feature.TEXT, Feature.LAUNCH, Feature.POWER_OFF);
    }

    @Override
    public void discover(TvSearch search) {
        await(gate, search);
        search.found("Sala", AddressRulesTest.ip(address));
        search.found(null, AddressRulesTest.ip(address));
        search.found("Fora", AddressRulesTest.ip("8.8.8.8"));
        then.accept(search);
    }

    static void await(CountDownLatch latch, TvSearch search) {
        try {
            while (!latch.await(5, TimeUnit.MILLISECONDS)) {
                if (search != null && search.stopped()) {
                    return;
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    @Override
    public TvPairing pair(InetAddress address, PairedTv renewed) throws TvError {
        if (renewed != null && another) {
            throw new TvError(TvError.ANOTHER_TV);
        }
        return pair(address);
    }

    @Override
    public TvPairing pair(InetAddress address) {
        pairings++;
        return new TvPairing() {
            private final CountDownLatch closed = new CountDownLatch(1);

            @Override
            public Method method() {
                return method;
            }

            @Override
            public boolean matches(String code) {
                return "A3F09C".equals(code);
            }

            @Override
            public PairedTv finish(String code) throws TvError {
                if (method == Method.CODE && !matches(code)) {
                    throw new TvError(TvError.WRONG_CODE);
                }
                if (method == Method.ALLOW) {
                    try {
                        while (!gate.await(5, TimeUnit.MILLISECONDS)) {
                            if (closed.getCount() == 0) {
                                throw new TvError(TvError.CANCELLED);
                            }
                        }
                    } catch (InterruptedException e) {
                        throw new TvError(TvError.CANCELLED);
                    }
                }
                return new PairedTv(null, id(), "Sala", address.getHostAddress(), null, Map.of());
            }

            @Override
            public void close() {
                pairingsClosed++;
                closed.countDown();
            }
        };
    }

    @Override
    public TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) throws TvError {
        openings.incrementAndGet();
        try {
            openGate.await(5, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            throw new TvError(TvError.UNREACHABLE);
        }
        if (openError != null) {
            throw openError;
        }
        FakeLink link = new FakeLink(tv.with(PairedTv.CERTIFICATE, certificate), listener);
        links.add(link);
        listener.onState(new TvState("on", null, 22));
        return link;
    }

    public class FakeLink implements TvLink {

        final PairedTv tv;
        final Listener listener;
        volatile boolean open = true;

        FakeLink(PairedTv tv, Listener listener) {
            this.tv = tv;
            this.listener = listener;
        }

        @Override
        public PairedTv tv() {
            return tv;
        }

        @Override
        public boolean isOpen() {
            return open;
        }

        @Override
        public void key(String key, Direction direction) throws TvError {
            TvError error = keyError;
            if (error != null) {
                throw error;
            }
            sent.add(key);
        }

        @Override
        public TvInput.Listed inputs() throws TvError {
            return inputs == null ? TvLink.super.inputs() : inputs;
        }

        @Override
        public void selectInput(String input) throws TvError {
            sent.add("input:" + inputs().find(input).id());
        }

        @Override
        public void text(String text) {
            sent.add("text:" + text.length());
        }

        @Override
        public void launch(String link) {
            sent.add("launch:" + link);
        }

        @Override
        public List<TvApp> apps() throws TvError {
            if (apps == null) {
                throw new TvError(TvError.UNSUPPORTED);
            }
            if (appsAside) {
                await(gate, null);
            }
            return apps;
        }

        @Override
        public boolean listsAppsAside() {
            return appsAside;
        }

        @Override
        public void askAdb(TvQuestion question) throws TvError {
            question.show();
            try {
                while (!adbGate.await(5, TimeUnit.MILLISECONDS)) {
                    question.refuseCancelled();
                }
            } catch (InterruptedException e) {
                throw new TvError(TvError.CANCELLED);
            }
            if (adbError != null) {
                throw adbError;
            }
            adb = "granted";
        }

        @Override
        public void launchApp(String app) {
            sent.add("app:" + app);
        }

        @Override
        public String powerOff() {
            sent.add("POWER");
            return "off";
        }

        /** The TV ends the connection. */
        public void drop() {
            open = false;
            listener.onClosed(null);
        }

        @Override
        public void close() {
            open = false;
        }
    }
}
