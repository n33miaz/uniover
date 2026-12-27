package br.uniover.app.climate.gree;

import br.uniover.app.climate.ClimateLimits;
import br.uniover.app.climate.UdpQuestion;
import br.uniover.app.climate.UnitNetwork;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.TvError;
import java.net.InetAddress;
import java.util.Set;
import java.util.function.Predicate;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Tells a unit the Wi-Fi of the home, inside the network the unit makes. There the unit is the gateway, which the rule of every
 * other connection refuses: here it is the only address allowed, and only in the network that was joined for this.
 */
public final class GreeSetup {

    /** RFC 1918, for IPv4. */
    public static final Predicate<InetAddress> PRIVATE = InetAddress::isSiteLocalAddress;

    private final UnitNetwork network;
    private final Predicate<InetAddress> rule;
    private final ClimateLimits limits;

    public GreeSetup(UnitNetwork network, Predicate<InetAddress> rule, ClimateLimits limits) {
        this.network = network;
        this.rule = rule;
        this.limits = limits;
    }

    /**
     * Sends both once, and keeps neither. {@link TvError#UNCERTAIN}: they left and the unit did not confirm them, which also
     * happens when it changes to the other network at once.
     */
    public void send(String wifi, String password) throws TvError {
        try {
            network.join(limits.joinMs);
            InetAddress unit = gateway(network.current());
            String question;
            try {
                question = GreeText.of(new JSONObject().put("t", "wlan").put("ssid", wifi).put("psw", password));
            } catch (JSONException e) {
                throw new TvError(TvError.FAILED);
            }
            int[] result = new int[1];
            boolean answered = UdpQuestion.ask(network, unit, limits.greePort, question, limits.answerMs, (from, text) -> {
                JSONObject answer = from.equals(unit) ? GreeText.read(text) : null;
                result[0] = answer == null ? 0 : answer.optInt("r", 200);
                return answer != null;
            });
            if (!answered) {
                throw new TvError(TvError.UNCERTAIN);
            }
            if (result[0] != 200) {
                throw new TvError(TvError.FAILED);
            }
        } finally {
            network.release();
        }
    }

    private InetAddress gateway(LocalNetwork joined) throws TvError {
        if (joined == null || Set.copyOf(joined.gateways()).size() != 1 || !rule.test(joined.gateways().get(0))) {
            throw new TvError(TvError.UNREACHABLE);
        }
        return joined.gateways().get(0);
    }

    /** The person left the page: a network that is still being asked for is given up. */
    public void cancel() {
        network.release();
    }
}
