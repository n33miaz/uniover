package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;

import android.content.Context;
import android.content.SharedPreferences;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;

@RunWith(RobolectricTestRunner.class)
public class CommandCounterTest {

    private Context context;
    private SharedPreferences stored;
    private CommandCounter counter;

    @Before
    public void setUp() {
        context = RuntimeEnvironment.getApplication();
        stored = context.getSharedPreferences("tv-commands", Context.MODE_PRIVATE);
        counter = new CommandCounter(context);
    }

    private void store(LocalDate day, int count) {
        stored.edit().putString("day", day.toString()).putInt("count", count).commit();
    }

    @Test
    public void startsAtZeroAndCountsEachCommand() {
        assertEquals(0, counter.count());
        counter.add();
        assertEquals(1, counter.count());
        counter.add();
        counter.add();
        assertEquals(3, counter.count());
    }

    @Test
    public void readingDoesNotCount() {
        counter.add();
        counter.count();
        counter.count();
        assertEquals(1, counter.count());
    }

    @Test
    public void theCountOfTheDaySurvivesARestart() {
        counter.add();
        counter.add();
        CommandCounter restarted = new CommandCounter(context);
        assertEquals(2, restarted.count());
        restarted.add();
        assertEquals(3, restarted.count());
    }

    @Test
    public void theCountOfYesterdayIsNotTheCountOfToday() {
        store(LocalDate.now().minusDays(1), 41);
        assertEquals(0, counter.count());
        counter.add();
        assertEquals(1, counter.count());
        assertEquals(LocalDate.now().toString(), stored.getString("day", null));
    }

    @Test
    public void aDayAheadOfTheClockIsNotToday() {
        store(LocalDate.now().plusDays(1), 41);
        assertEquals(0, counter.count());
        counter.add();
        assertEquals(1, counter.count());
    }

    @Test
    public void anIncompleteRecordCountsAsZero() {
        stored.edit().putInt("count", 41).commit();
        assertEquals(0, counter.count());
        stored.edit().clear().putString("day", LocalDate.now().toString()).commit();
        assertEquals(0, counter.count());
        counter.add();
        assertEquals(1, counter.count());
    }

    @Test
    public void anUnreadableDayCountsAsZero() {
        stored.edit().putString("day", "not a day").putInt("count", 41).commit();
        assertEquals(0, counter.count());
        counter.add();
        assertEquals(1, counter.count());
    }

    @Test
    public void storesOnlyTheDayAndTheCount() {
        counter.add();
        assertEquals(Set.of("day", "count"), stored.getAll().keySet());
        assertEquals(LocalDate.now().toString(), stored.getString("day", null));
        assertEquals(1, stored.getInt("count", 0));
    }

    @Test
    public void commandsSentTogetherAreAllCounted() throws Exception {
        int threads = 4;
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            List<Future<?>> results = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                results.add(
                    pool.submit(() -> {
                        start.await();
                        for (int n = 0; n < 50; n++) {
                            counter.add();
                        }
                        return null;
                    })
                );
            }
            start.countDown();
            for (Future<?> result : results) {
                result.get(10, TimeUnit.SECONDS);
            }
            assertEquals(200, counter.count());
        } finally {
            pool.shutdownNow();
        }
    }
}
