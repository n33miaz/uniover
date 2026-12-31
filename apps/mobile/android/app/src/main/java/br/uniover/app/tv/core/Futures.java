package br.uniover.app.tv.core;

import java.util.concurrent.CompletableFuture;

/** What {@link CompletableFuture} only has from a later Android than the oldest one of the app. */
public final class Futures {

    private Futures() {}

    /** {@code CompletableFuture.failedFuture}, which needs Android 12. */
    public static <T> CompletableFuture<T> failed(Throwable error) {
        CompletableFuture<T> future = new CompletableFuture<>();
        future.completeExceptionally(error);
        return future;
    }
}
