package br.uniover.app.seal;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.concurrent.atomic.AtomicLong;
import org.junit.Test;

public class WrongCodesTest {

    private final AtomicLong now = new AtomicLong(1_000);
    private final WrongCodes codes = new WrongCodes(now::get);

    private void add(String delivery, int times) {
        for (int i = 0; i < times; i++) {
            codes.add(delivery);
        }
    }

    @Test
    public void theFifthEndsADeliveryAndNoOther() {
        add("a", 3);
        assertFalse("the fourth", codes.add("a"));
        assertFalse(codes.isRefused("a"));
        assertTrue("the fifth", codes.add("a"));
        assertTrue(codes.isRefused("a"));
        assertFalse(codes.isRefused("b"));
        assertFalse(codes.add("b"));
    }

    @Test
    public void countsUntilAnHourAfterTheLastWrongCode() {
        add("a", 4);
        now.addAndGet(WrongCodes.KEEP_MS);
        assertTrue("the count goes on", codes.add("a"));
        now.addAndGet(WrongCodes.KEEP_MS);
        assertTrue(codes.isRefused("a"));
        now.addAndGet(1);
        assertFalse(codes.isRefused("a"));
    }

    @Test
    public void remembersALimitedNumberOfDeliveries() {
        add("first", 5);
        add("second", 5);
        for (int i = 0; i < WrongCodes.DELIVERIES - 2; i++) {
            codes.add("other " + i);
        }
        assertTrue("all of them fit", codes.isRefused("first"));
        codes.add("first");
        codes.add("one more");
        assertFalse("the one without a wrong code for longer left", codes.isRefused("second"));
        assertTrue(codes.isRefused("first"));
    }
}
