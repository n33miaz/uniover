package br.uniover.app.tv.core;

import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutionException;
import org.junit.Test;

public class FuturesTest {

    @Test
    public void aFailedFutureIsAlreadyDoneWithTheSameError() {
        TvError error = new TvError(TvError.BUSY);

        CompletableFuture<Void> future = Futures.failed(error);

        assertTrue(future.isDone());
        assertTrue(future.isCompletedExceptionally());
        assertSame(error, assertThrows(ExecutionException.class, future::get).getCause());
        assertSame(error, assertThrows(CompletionException.class, future::join).getCause());
    }

    @Test
    public void aFailedFutureNeedsAnError() {
        assertThrows(NullPointerException.class, () -> Futures.failed(null));
    }
}
