package br.uniover.app.tv.adb;

import android.content.Context;
import br.uniover.app.tv.core.CleanupReport;
import br.uniover.app.tv.core.LivreRequest;
import br.uniover.app.tv.core.LivreState;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvTools;
import br.uniover.app.tv.core.Vault;
import java.io.File;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;
import java.util.function.Predicate;

/** Cleanup and TV Livre by the debugging port, on a TV that accepted this phone there. */
public final class AdbTools implements TvTools {

    private interface Work<T> {
        T run(AdbShell shell) throws TvError;
    }

    private final AdbTvs adb;
    private final LivreRecords records;
    private final ReleaseApk apk;
    private final Predicate<byte[]> isPhoto;
    private final TvLimits limits;
    private final LongSupplier clock;
    /** The TVs with a task running. */
    private final Set<String> busy = ConcurrentHashMap.newKeySet();

    public static AdbTools create(Context context, AdbTvs adb, File folder, Vault vault, TvLimits limits, LongSupplier clock) {
        return new AdbTools(
            adb,
            new LivreRecords(new File(folder, "tv-livre"), vault),
            new ReleaseApk(ReleaseApk.RELEASE, new HttpsWeb(), content -> AndroidFiles.readApk(context, content), limits),
            AndroidFiles::isPhoto,
            limits,
            clock
        );
    }

    AdbTools(
        AdbTvs adb,
        LivreRecords records,
        ReleaseApk apk,
        Predicate<byte[]> isPhoto,
        TvLimits limits,
        LongSupplier clock
    ) {
        this.adb = adb;
        this.records = records;
        this.apk = apk;
        this.isPhoto = isPhoto;
        this.limits = limits;
        this.clock = clock;
    }

    @Override
    public CleanupReport cleanup(PairedTv tv, boolean closeApps) throws TvError {
        return alone(tv, shell -> new Cleanup(shell, limits, clock).run(closeApps));
    }

    @Override
    public CleanupReport cleanupLight(PairedTv tv, int belowMb, String front) throws TvError {
        return alone(tv, shell -> new Cleanup(shell, limits, clock).light(belowMb, front));
    }

    @Override
    public LivreState livre(PairedTv tv, LivreRequest request) throws TvError {
        return alone(tv, shell -> {
            Livre livre = new Livre(shell, records, tv.data().get(AdbTvs.SERIAL), apk, isPhoto, limits);
            livre.run(request);
            CompletableFuture<String> published = CompletableFuture.supplyAsync(apk::publishedVersion);
            try {
                LivreState state = livre.read();
                return state.after(livre.deferred(), livre.notice(), state.installed() ? published.join() : null);
            } catch (TvError e) {
                // What was asked is done; only the reading after it failed.
                throw request.action() == LivreRequest.Action.STATUS ? e : new TvError(TvError.UNCERTAIN);
            }
        });
    }

    private <T> T alone(PairedTv tv, Work<T> work) throws TvError {
        if (!adb.isAllowed(tv)) {
            throw new TvError(TvError.ADB_UNAUTHORIZED);
        }
        if (!busy.add(tv.id())) {
            throw new TvError(TvError.BUSY);
        }
        try (AdbShell shell = adb.shell(tv)) {
            return work.run(shell);
        } finally {
            busy.remove(tv.id());
        }
    }

    static void pause(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
