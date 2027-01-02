package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.seal.KeySealTest;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** What of a paired TV goes sealed to a PC. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class PhonePermissionTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private SamsungBench bench;

    @Before
    public void setUp() throws Exception {
        bench = new SamsungBench(folder.getRoot());
    }

    @After
    public void tearDown() throws Exception {
        bench.close();
    }

    private String refusal(PairedTv tv) {
        return assertThrows(TvError.class, () -> bench.family.permission(tv)).code;
    }

    /** The field of a rule: {@code /token minLength} or {@code / required token}. */
    private static String field(String rule) {
        String[] parts = rule.split("[ ;]+");
        return parts[0].length() > 1 ? parts[0].substring(1) : parts[2];
    }

    @Test
    public void acceptsAndRefusesTheContentsOfTheContract() throws Exception {
        JSONArray contents = KeySealTest.contract("tv").getJSONArray("contents");
        assertTrue(contents.length() > 0);
        for (int i = 0; i < contents.length(); i++) {
            JSONObject one = contents.getJSONObject(i);
            String wrong = PhonePermission.wrong(new JSONObject(one.getString("content")));
            assertEquals(one.getString("case"), one.isNull("rule") ? null : field(one.getString("rule")), wrong);
        }
    }

    @Test
    public void givesWhatThePairingStoredWithoutAskingTheTv() throws Exception {
        PairedTv tv = bench.tvs.get(SamsungBench.ID);
        bench.tv.requests.clear();
        JSONObject content = new JSONObject(bench.family.permission(tv));
        assertNull(PhonePermission.wrong(content));
        assertEquals("UniOver Phone", content.getString("name"));
        assertEquals(FakeSamsungTv.TOKEN, content.getString("token"));
        assertEquals(FakeSamsungTv.DEVICE, content.getString("device"));
        assertEquals(tv.data().get(PairedTv.CERTIFICATE), content.getString("certificate"));
        assertEquals(0, bench.openings());
        assertTrue(bench.tv.requests.isEmpty());
    }

    @Test
    public void nothingThatIsMissingIsMadeUp() throws Exception {
        PairedTv tv = bench.tvs.get(SamsungBench.ID);
        for (String field : List.of(SamsungFamily.TOKEN, PairedTv.CERTIFICATE)) {
            assertEquals(field, TvError.NOT_PAIRED, refusal(tv.without(field)));
        }
        assertEquals(TvError.NO_IDENTITY, refusal(tv.without(SamsungFamily.DEVICE)));
        assertEquals(TvError.NO_IDENTITY, refusal(tv.with(SamsungFamily.DEVICE, "uuid:" + FakeSamsungTv.DEVICE)));
    }

    @Test
    public void aTvThatRefusedThisPhoneIsNotGiven() throws Exception {
        bench.answers(FakeSamsungTv.Allow.REFUSE);
        assertEquals(TvError.NOT_PAIRED, bench.result());
        assertEquals(TvError.NOT_PAIRED, refusal(bench.tvs.get(SamsungBench.ID)));
    }

    @Test
    public void aSilentTvInItsLongRestStillGivesIt() throws Exception {
        bench.silence();
        bench.options.silentOpenings = 1;
        bench.result();
        assertTrue(bench.family.permission(bench.tvs.get(SamsungBench.ID)).contains(FakeSamsungTv.TOKEN));
    }
}
