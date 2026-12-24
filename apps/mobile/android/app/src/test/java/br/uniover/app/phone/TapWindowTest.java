package br.uniover.app.phone;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class TapWindowTest {

    private final TapWindow taps = new TapWindow(10);

    private void tap(long at) {
        taps.down(100, 100);
        taps.up(103, 104, at);
    }

    @Test
    public void allowsOneThingPerTap() {
        assertFalse(taps.take(0));
        tap(1_000);
        assertTrue(taps.take(1_000 + TapWindow.TAP_MS));
        assertFalse(taps.take(1_000 + TapWindow.TAP_MS));
    }

    @Test
    public void isForgottenAfterAWhile() {
        tap(1_000);
        assertFalse(taps.take(1_001 + TapWindow.TAP_MS));
        assertFalse(taps.take(1_000));
    }

    @Test
    public void aScrollIsNoTap() {
        taps.down(100, 100);
        taps.up(100, 111, 1_000);
        assertFalse(taps.take(1_000));
    }

    @Test
    public void aSecondFingerIsNoTap() {
        taps.down(100, 100);
        taps.cancel();
        taps.up(100, 100, 1_000);
        assertFalse(taps.take(1_000));
    }

    @Test
    public void anotherPageStartsWithoutIt() {
        tap(1_000);
        taps.clear();
        assertFalse(taps.take(1_000));
    }
}
