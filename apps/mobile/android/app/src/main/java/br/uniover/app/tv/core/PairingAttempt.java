package br.uniover.app.tv.core;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/** One pairing of {@link TvSessions}: from the code or question on the screen to the TV in the list. */
final class PairingAttempt {

    final String foundId;
    final CompletableFuture<TvPairing.Method> started = new CompletableFuture<>();
    private final TvSessions sessions;
    private final TvSessions.Seen tv;
    private final TvFamily family;
    /** The id of the pairing being renewed, or {@code null}. */
    private final String of;
    private TvPairing open;
    private String ended;
    private int mistyped;

    PairingAttempt(TvSessions sessions, String foundId, TvSessions.Seen tv, TvFamily family, String of) {
        this.sessions = sessions;
        this.foundId = foundId;
        this.tv = tv;
        this.family = family;
        this.of = of;
    }

    void start() {
        TvPairing.Method method;
        try {
            PairedTv renewed = of == null ? null : sessions.tvs.get(of);
            if (renewed != null && !renewed.family().equals(family.id())) {
                throw new TvError(TvError.ANOTHER_TV);
            }
            TvPairing next = family.pair(tv.address(), renewed);
            synchronized (this) {
                open = next;
                if (ended != null) {
                    next.close();
                    throw new TvError(ended);
                }
            }
            method = next.method();
        } catch (TvError | RuntimeException e) {
            sessions.drop(this);
            started.completeExceptionally(TvSessions.asTvError(e));
            return;
        }
        sessions.timer.schedule(() -> sessions.expire(this), sessions.limits.pairWaitMs, TimeUnit.MILLISECONDS);
        started.complete(method);
        if (method == TvPairing.Method.CODE) {
            return;
        }
        CompletableFuture<PairedTv> answer = new CompletableFuture<>();
        finish(null, answer);
        sessions.drop(this);
        answer.whenComplete((paired, error) ->
            sessions.events.pairing(
                foundId,
                error == null ? "done" : "failed",
                paired,
                error == null ? null : TvSessions.asTvError(error).code
            )
        );
    }

    synchronized boolean waitsCode() {
        return open != null && ended == null && open.method() == TvPairing.Method.CODE;
    }

    /** The code was mistyped and there are tries left: the pairing stays as it is. */
    synchronized boolean triesAgain(String code) {
        try {
            return !open.matches(code) && ++mistyped < sessions.limits.pairTries;
        } catch (TvError e) {
            // The same error ends the pairing in finish.
            return false;
        }
    }

    void finish(String code, CompletableFuture<PairedTv> answer) {
        try {
            PairedTv accepted = open.finish(code);
            String name = accepted.name() == null ? tv.name() : TvSessions.cleanName(accepted.name());
            answer.complete(
                sessions.remember(
                    family,
                    new PairedTv(null, family.id(), name, accepted.address(), accepted.mac(), accepted.data())
                )
            );
        } catch (TvError | RuntimeException e) {
            String why;
            synchronized (this) {
                why = ended;
            }
            answer.completeExceptionally(why == null ? TvSessions.asTvError(e) : new TvError(why));
        } finally {
            open.close();
        }
    }

    synchronized void giveUp(String why) {
        ended = why;
        if (open != null) {
            TvPairing closing = open;
            // It may write to the TV, and this may run on the thread of the page.
            sessions.pool.execute(closing::close);
        }
    }
}
