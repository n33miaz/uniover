package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.TvPower.State;
import org.junit.Test;

/** Each change of the power of a TV, with a time that only the test moves. */
public class TvPowerTest {

    private final TvLimits limits = new TvLimits();
    private final TvPower power = new TvPower(limits);
    private long now = 1_000_000;

    private State look(TvLook look) {
        power.answered(power.ask(), look, now);
        return power.state();
    }

    /** Silence for {@code ms}, asked as often as the app asks. */
    private State silentFor(long ms) {
        long until = now + ms;
        look(TvLook.SILENT);
        while (now < until) {
            now = Math.min(until, now + limits.lookAgainMs);
            look(TvLook.SILENT);
        }
        return power.state();
    }

    private void on() {
        power.opened();
        power.told("on");
        assertEquals(State.ON, power.state());
    }

    @Test
    public void startsWithoutKnowing() {
        assertEquals(State.UNKNOWN, power.state());
    }

    @Test
    public void followsWhatTheSessionTells() {
        on();
        power.told("off");
        assertEquals("a TV that says it is off still answers", State.STANDBY, power.state());
        power.told("unknown");
        assertEquals("not telling changes nothing", State.STANDBY, power.state());
        power.told("on");
        assertEquals(State.ON, power.state());
    }

    @Test
    public void followsWhatIsAsked() {
        assertEquals(State.ON, look(TvLook.ON));
        assertEquals(State.STANDBY, look(TvLook.STANDBY));
        assertEquals("somebody answers, and does not say", State.UNKNOWN, look(TvLook.ANSWERS));
        look(TvLook.ON);
        assertEquals(State.UNKNOWN, look(TvLook.NOTHING));
    }

    @Test
    public void aTvThatLeavesWithoutAWordIsOffOnlyAfterItsTime() {
        on();
        power.lost();
        assertEquals(State.UNKNOWN, power.state());
        assertEquals(State.UNKNOWN, silentFor(limits.offAfterOnMs - 1));
        assertTrue(power.silent());
        now++;
        assertEquals(State.OFF, look(TvLook.SILENT));
        assertFalse("nothing else to wait for", power.silent());
        assertEquals(State.OFF, look(TvLook.SILENT));
    }

    @Test
    public void aTvInStandbyThatLeavesTheNetworkIsOffSooner() {
        on();
        power.told("off");
        power.lost();
        assertEquals("the last word holds", State.STANDBY, power.state());
        assertEquals(State.STANDBY, silentFor(limits.offAfterStandbyMs - 1));
        now++;
        assertEquals(State.OFF, look(TvLook.SILENT));
    }

    @Test
    public void timeAloneIsNotEnough() {
        on();
        look(TvLook.SILENT);
        now += limits.offAfterOnMs * 10;
        assertEquals("two questions", State.UNKNOWN, look(TvLook.SILENT));
        assertEquals(State.OFF, look(TvLook.SILENT));
    }

    @Test
    public void anAnswerStartsTheCountAgain() {
        on();
        silentFor(limits.offAfterOnMs - 1);
        assertEquals(State.ON, look(TvLook.ON));
        assertEquals(State.UNKNOWN, silentFor(limits.offAfterOnMs - 1));
        assertEquals(State.UNKNOWN, look(TvLook.ANSWERS));
        assertEquals(State.UNKNOWN, silentFor(limits.offAfterOnMs - 1));
    }

    @Test
    public void aTvThatNeverSpokeHereIsNotOff() {
        assertEquals(State.UNKNOWN, silentFor(limits.offAfterOnMs * 4));
        assertFalse(power.silent());
        look(TvLook.ANSWERS);
        assertEquals("another device may have the address", State.UNKNOWN, silentFor(limits.offAfterOnMs * 4));
    }

    @Test
    public void comesBackFromOff() {
        for (TvLook look : new TvLook[] { TvLook.ON, TvLook.STANDBY, TvLook.ANSWERS }) {
            on();
            assertEquals(State.OFF, silentFor(limits.offAfterOnMs));
            State expected = look == TvLook.ON ? State.ON : look == TvLook.STANDBY ? State.STANDBY : State.UNKNOWN;
            assertEquals(expected, look(look));
        }
        on();
        silentFor(limits.offAfterOnMs);
        power.opened();
        assertEquals(State.UNKNOWN, power.state());
    }

    @Test
    public void aLateAnswerToAnOlderQuestionIsIgnored() {
        on();
        int old = power.ask();
        power.told("off");
        power.answered(old, TvLook.ON, now);
        assertEquals("the session spoke after the question", State.STANDBY, power.state());

        int first = power.ask();
        int second = power.ask();
        power.answered(second, TvLook.ON, now);
        power.answered(first, TvLook.STANDBY, now);
        assertEquals("a newer question was answered first", State.ON, power.state());
    }

    @Test
    public void whoLeavesForgetsTheStateAndNotThatTheTvSpoke() {
        on();
        int old = power.ask();
        power.leave();
        assertEquals(State.UNKNOWN, power.state());
        power.answered(old, TvLook.ON, now);
        assertEquals(State.UNKNOWN, power.state());
        assertEquals(State.OFF, silentFor(limits.offAfterOnMs));
    }

    @Test
    public void anotherNetworkForgetsEverything() {
        on();
        silentFor(limits.offAfterOnMs);
        int old = power.ask();
        power.networkChanged();
        assertEquals(State.UNKNOWN, power.state());
        power.answered(old, TvLook.SILENT, now);
        assertEquals(State.UNKNOWN, silentFor(limits.offAfterOnMs * 4));
    }

    @Test
    public void noNetworkInTheMiddleOfTheSilenceStartsItAgain() {
        on();
        silentFor(limits.offAfterOnMs - 1);
        look(TvLook.NOTHING);
        now += limits.offAfterOnMs;
        assertEquals(State.UNKNOWN, silentFor(limits.offAfterOnMs - 1));
    }
}
