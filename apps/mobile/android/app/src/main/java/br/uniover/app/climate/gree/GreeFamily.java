package br.uniover.app.climate.gree;

import br.uniover.app.climate.ClimateCodes;
import br.uniover.app.climate.ClimateFamily;
import br.uniover.app.climate.ClimateLimits;
import br.uniover.app.climate.ClimateState;
import br.uniover.app.climate.ClimateState.Can;
import br.uniover.app.climate.ClimateState.Reading;
import br.uniover.app.climate.UdpQuestion;
import br.uniover.app.tv.core.AddressRules;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.security.GeneralSecurityException;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Units of the Gree family: JSON messages over UDP, encrypted with a key that the unit gives to who asks for it. */
public final class GreeFamily implements ClimateFamily {

    static final String ID = "gree";
    static final String SCAN = "{\"t\":\"scan\"}";
    private static final String KEY = "key";
    private static final String CIPHER = "cipher";
    private static final int KEY_BYTES = 16;
    private static final Pattern MAC = Pattern.compile("[0-9A-Fa-f]{12}");

    private static final String POWER = "Pow";
    private static final String MODE = "Mod";
    private static final String TARGET = "SetTem";
    private static final String FAN = "WdSpd";
    private static final String SENSOR = "TemSen";
    /** While one of these is on, the unit ignores the speed of the fan. */
    private static final List<String> OVER_FAN = List.of("Tur", "Quiet");
    private static final List<String> COLUMNS = List.of(POWER, MODE, TARGET, FAN, SENSOR, "Tur", "Quiet");

    /** The place in the list is the number of the protocol. */
    private static final List<String> MODES = List.of("auto", "cool", "dry", "fan", "heat");
    /** The five speeds of some units in the three of the site. */
    private static final List<String> FANS = List.of("auto", "low", "medium", "medium", "medium", "high");
    private static final Map<String, Integer> FAN_NUMBERS = Map.of("auto", 0, "low", 1, "medium", 3, "high", 5);
    private static final int MIN = 16;
    private static final int MAX = 30;
    /** The sensor adds this to the degrees, so that it never says a negative number. Some units do not add it. */
    private static final int SENSOR_OFFSET = 40;

    private interface Reader<T> {
        /** {@code null}: this is not the answer. */
        T read(JSONObject message);
    }

    private final NetworkAccess network;
    private final Function<LocalNetwork, InetAddress> broadcast;
    private final AddressRules.Check rule;
    private final ClimateLimits limits;

    /** {@code broadcast}: where a search goes on a network, or {@code null} on one where none may be sent. */
    public GreeFamily(
        NetworkAccess network,
        Function<LocalNetwork, InetAddress> broadcast,
        AddressRules.Check rule,
        ClimateLimits limits
    ) {
        this.network = network;
        this.broadcast = broadcast;
        this.rule = rule;
        this.limits = limits;
    }

    @Override
    public String id() {
        return ID;
    }

    // --- which units there are ----------------------------------------------------------------------

    @Override
    public void search(Search search) throws TvError {
        NetworkAccess home = network.snapshot();
        InetAddress all = home == null ? null : broadcast.apply(home.current());
        if (all == null) {
            throw new TvError(TvError.NO_NETWORK);
        }
        UdpQuestion.ask(home, all, limits.greePort, SCAN, limits.searchMs, (from, text) -> {
            JSONObject message = GreeText.read(text);
            JSONObject device = message == null || !rule.allows(from) ? null : device(message);
            return device != null && !search.found(device.optString("name"), identity(device.optString("mac")), from);
        });
    }

    /** What a unit says of itself; {@code null} when the message is another one. */
    private static JSONObject device(JSONObject message) {
        GreeCipher cipher = GreeCipher.of(message);
        JSONObject device = cipher.open(message, cipher.shared);
        return device != null && "dev".equals(device.optString("t")) && MAC.matcher(device.optString("mac")).matches()
            ? device
            : null;
    }

    private static String identity(String mac) {
        return mac.toLowerCase(Locale.ROOT);
    }

    @Override
    public String identity(PairedTv unit) {
        return identity(unit.mac());
    }

    // --- its key ------------------------------------------------------------------------------------

    /** Asks for the search again first: some units only give their key right after it, and it tells a silent unit from none. */
    @Override
    public PairedTv connect(InetAddress address) throws TvError {
        JSONObject[] first = new JSONObject[1];
        JSONObject device = ask(address, SCAN, message -> {
            first[0] = message;
            return device(message);
        });
        if (device == null) {
            throw new TvError(TvError.UNREACHABLE);
        }
        // The answer to a search may use the first encryption in a unit that only takes the second.
        List<GreeCipher> order = GreeCipher.of(first[0]) == GreeCipher.GCM
            ? List.of(GreeCipher.GCM, GreeCipher.ECB)
            : List.of(GreeCipher.ECB, GreeCipher.GCM);
        String mac = device.optString("mac");
        for (GreeCipher cipher : order) {
            String key = key(address, mac, cipher);
            if (key != null) {
                Map<String, String> data = Map.of(KEY, key, CIPHER, cipher.name());
                PairedTv unit = new PairedTv(null, ID, device.optString("name"), address.getHostAddress(), mac, data);
                if (columns(unit, address) != null) {
                    return unit;
                }
            }
        }
        throw new TvError(ClimateCodes.CLOUD_ONLY);
    }

    private String key(InetAddress address, String mac, GreeCipher cipher) throws TvError {
        JSONObject question = json("t", "bind", "mac", mac, "uid", 0);
        return ask(address, message(cipher, cipher.shared, mac, 1, question), message -> {
            JSONObject answer = answer(message, cipher, cipher.shared, "bindok", mac);
            String key = answer == null ? "" : answer.optString("key");
            return key.length() == KEY_BYTES && key.chars().allMatch(c -> c < 128) ? key : null;
        });
    }

    @Override
    public boolean proves(PairedTv unit, InetAddress address) {
        try {
            return columns(unit, address) != null;
        } catch (TvError e) {
            return false;
        }
    }

    // --- its state ----------------------------------------------------------------------------------

    @Override
    public Reading read(PairedTv unit) throws TvError {
        return reading(present(unit));
    }

    @Override
    public Reading apply(PairedTv unit, ClimateState wanted) throws TvError {
        Map<String, Integer> before = present(unit);
        Reading was = reading(before);
        check(before.containsKey(MODE), wanted.mode(), MODES.contains(String.valueOf(wanted.mode())));
        check(before.containsKey(TARGET), wanted.target(), wanted.target() != null && wanted.target() >= MIN && wanted.target() <= MAX);
        check(before.containsKey(FAN), wanted.fan(), FAN_NUMBERS.containsKey(String.valueOf(wanted.fan())));

        JSONArray names = new JSONArray().put(POWER);
        JSONArray values = new JSONArray().put(wanted.power() ? 1 : 0);
        if (wanted.mode() != null) {
            names.put(MODE);
            values.put(MODES.indexOf(wanted.mode()));
        }
        if (wanted.target() != null) {
            names.put(TARGET);
            values.put(wanted.target().intValue());
        }
        if (wanted.fan() != null) {
            boolean same = wanted.fan().equals(was.state().fan());
            names.put(FAN);
            values.put(same ? before.get(FAN) : FAN_NUMBERS.get(wanted.fan()));
            for (String over : OVER_FAN) {
                if (!same && before.getOrDefault(over, 0) != 0) {
                    names.put(over);
                    values.put(0);
                }
            }
        }
        Integer result = ask(unit, json("t", "cmd", "opt", names, "p", values), "res", answer -> answer.optInt("r"));
        if (result == null) {
            throw new TvError(TvError.UNCERTAIN);
        }
        if (result != 200) {
            throw new TvError(TvError.FAILED);
        }
        Map<String, Integer> after;
        try {
            after = present(unit);
        } catch (TvError e) {
            throw new TvError(TvError.UNCERTAIN);
        }
        return reading(after);
    }

    /** {@code has}: the unit told this setting, so the whole state includes it. */
    private static void check(boolean has, Object value, boolean accepted) throws TvError {
        if (!has && value != null) {
            throw new TvError(TvError.UNSUPPORTED);
        }
        if (has && !accepted) {
            throw new TvError(TvError.INVALID);
        }
    }

    private static Reading reading(Map<String, Integer> columns) throws TvError {
        Integer power = columns.get(POWER);
        if (power == null) {
            throw new TvError(TvError.FAILED);
        }
        Integer target = columns.get(TARGET);
        Integer sensor = columns.get(SENSOR);
        Integer current = sensor == null || sensor <= 0 ? null : Integer.valueOf(sensor < SENSOR_OFFSET ? sensor : sensor - SENSOR_OFFSET);
        return new Reading(
            new ClimateState(
                power != 0,
                word(MODES, columns.get(MODE)),
                // Outside these it is not a target, as in the mode that only keeps a room from freezing.
                target == null || target < MIN || target > MAX ? null : target,
                current,
                word(FANS, columns.get(FAN))
            ),
            new Can(
                columns.containsKey(MODE) ? ClimateState.MODES : List.of(),
                columns.containsKey(FAN) ? ClimateState.FANS : List.of(),
                MIN,
                MAX,
                1
            )
        );
    }

    private static String word(List<String> words, Integer number) {
        return number == null || number < 0 || number >= words.size() ? null : words.get(number);
    }

    private Map<String, Integer> present(PairedTv unit) throws TvError {
        Map<String, Integer> columns = columns(unit, addressOf(unit));
        if (columns == null) {
            throw new TvError(TvError.UNREACHABLE);
        }
        return columns;
    }

    /** What the unit tells, by name; {@code null} without an answer. */
    private Map<String, Integer> columns(PairedTv unit, InetAddress address) throws TvError {
        JSONObject question = json("t", "status", "mac", unit.mac(), "cols", new JSONArray(COLUMNS));
        return ask(unit, address, question, "dat", answer -> {
            JSONArray names = answer.optJSONArray("cols");
            JSONArray values = answer.optJSONArray("dat");
            Map<String, Integer> columns = new HashMap<>();
            for (int i = 0; names != null && values != null && i < names.length(); i++) {
                if (values.opt(i) instanceof Number value) {
                    columns.put(names.optString(i), value.intValue());
                }
            }
            return columns;
        });
    }

    // --- messages -----------------------------------------------------------------------------------

    private <T> T ask(PairedTv unit, JSONObject question, String kind, Reader<T> reader) throws TvError {
        return ask(unit, addressOf(unit), question, kind, reader);
    }

    /** With the key of the unit, in both directions. */
    private <T> T ask(PairedTv unit, InetAddress address, JSONObject question, String kind, Reader<T> reader) throws TvError {
        String key = unit.data().get(KEY);
        GreeCipher cipher = GreeCipher.valueOf(unit.data().get(CIPHER));
        String text = message(cipher, key, unit.mac(), 0, question);
        return ask(address, text, message -> {
            JSONObject answer = answer(message, cipher, key, kind, unit.mac());
            return answer == null ? null : reader.read(answer);
        });
    }

    /** {@code null} when nothing that {@code reader} takes came from this address in time. */
    private <T> T ask(InetAddress address, String question, Reader<T> reader) throws TvError {
        if (!rule.allows(address)) {
            throw new TvError(TvError.UNREACHABLE);
        }
        Map<String, T> answer = new HashMap<>();
        UdpQuestion.ask(network, address, limits.greePort, question, limits.answerMs, (from, text) -> {
            JSONObject message = from.equals(address) ? GreeText.read(text) : null;
            T read = message == null ? null : reader.read(message);
            answer.put(KEY, read);
            return read != null;
        });
        return answer.get(KEY);
    }

    /** The content of an answer of this kind, from this unit; {@code null} for any other message. */
    private static JSONObject answer(JSONObject message, GreeCipher cipher, String key, String kind, String mac) {
        JSONObject answer = cipher.open(message, key);
        return answer != null && kind.equals(answer.optString("t")) && mac.equalsIgnoreCase(answer.optString("mac", mac))
            ? answer
            : null;
    }

    private static String message(GreeCipher cipher, String key, String mac, int i, JSONObject content) throws TvError {
        try {
            JSONObject message = cipher.seal(content, key);
            return GreeText.of(message.put("t", "pack").put("i", i).put("uid", 0).put("cid", "app").put("tcid", mac));
        } catch (JSONException | GeneralSecurityException e) {
            throw new TvError(TvError.FAILED);
        }
    }

    private static JSONObject json(Object... pairs) throws TvError {
        JSONObject json = new JSONObject();
        try {
            for (int i = 0; i < pairs.length; i += 2) {
                json.put((String) pairs[i], pairs[i + 1]);
            }
        } catch (JSONException e) {
            throw new TvError(TvError.FAILED);
        }
        return json;
    }

    private static InetAddress addressOf(PairedTv unit) throws TvError {
        try {
            return InetAddress.getByName(unit.address());
        } catch (UnknownHostException e) {
            throw new TvError(TvError.FAILED);
        }
    }
}
