package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.Test;

public class SlidingLimitTest {

    private static final long WINDOW = 1_000;

    private long now = 50_000;

    private SlidingLimit limit(int max) {
        return new SlidingLimit(max, WINDOW, () -> now);
    }

    private static int granted(SlidingLimit limit, int tries) {
        int granted = 0;
        for (int i = 0; i < tries; i++) {
            if (limit.tryUse()) {
                granted++;
            }
        }
        return granted;
    }

    @Test
    public void allowsUpToTheMaximumAndRefusesTheNext() {
        SlidingLimit limit = limit(3);
        assertTrue(limit.tryUse());
        assertTrue(limit.tryUse());
        assertTrue(limit.tryUse());
        assertFalse(limit.tryUse());
        assertFalse(limit.tryUse());
    }

    @Test
    public void aUseExpiresExactlyAtTheEndOfTheWindow() {
        SlidingLimit limit = limit(1);
        assertTrue(limit.tryUse());
        now += WINDOW - 1;
        assertFalse(limit.tryUse());
        now += 1;
        assertTrue(limit.tryUse());
        assertFalse(limit.tryUse());
    }

    @Test
    public void usesExpireOneByOneAndNotTogether() {
        SlidingLimit limit = limit(2);
        assertTrue(limit.tryUse());
        now += 600;
        assertTrue(limit.tryUse());
        now += 400;
        assertEquals(1, granted(limit, 5));
        now += 600;
        assertEquals(1, granted(limit, 5));
    }

    @Test
    public void aRefusedUseDoesNotExtendTheWait() {
        SlidingLimit limit = limit(1);
        assertTrue(limit.tryUse());
        for (int i = 0; i < 9; i++) {
            now += 100;
            assertFalse(limit.tryUse());
        }
        now += 100;
        assertTrue(limit.tryUse());
    }

    @Test
    public void aLongPauseGivesBackTheMaximumAndNoMore() {
        SlidingLimit limit = limit(3);
        assertEquals(3, granted(limit, 5));
        now += 100 * WINDOW;
        assertEquals(3, granted(limit, 5));
    }

    @Test
    public void aMaximumOfZeroRefusesEverything() {
        SlidingLimit limit = limit(0);
        assertFalse(limit.tryUse());
        now += 10 * WINDOW;
        assertFalse(limit.tryUse());
    }

    @Test
    public void eachLimitCountsItsOwnUses() {
        SlidingLimit one = limit(1);
        SlidingLimit other = limit(1);
        assertTrue(one.tryUse());
        assertTrue(other.tryUse());
        assertFalse(one.tryUse());
    }

    @Test
    public void noWindowEverHoldsMoreThanTheMaximum() {
        int max = 4;
        SlidingLimit limit = limit(max);
        Random steps = new Random(7);
        List<Long> uses = new ArrayList<>();
        for (int i = 0; i < 5_000; i++) {
            now += steps.nextInt(200);
            long inWindow = uses.stream().filter(at -> now - at < WINDOW).count();
            assertEquals("at " + now, inWindow < max, limit.tryUse());
            if (inWindow < max) {
                uses.add(now);
            }
            uses.removeIf(at -> now - at >= WINDOW);
        }
    }

    @Test
    public void threadsShareOneMaximum() throws Exception {
        SlidingLimit limit = limit(50);
        int threads = 8;
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            List<Future<Integer>> results = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                results.add(
                    pool.submit(() -> {
                        start.await();
                        return granted(limit, 200);
                    })
                );
            }
            start.countDown();
            int granted = 0;
            for (Future<Integer> result : results) {
                granted += result.get(10, TimeUnit.SECONDS);
            }
            assertEquals(50, granted);
        } finally {
            pool.shutdownNow();
        }
    }
}
