package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.TvError;
import java.io.IOException;
import java.io.StringReader;
import java.net.InetAddress;
import java.net.URI;
import java.util.Map;
import java.util.function.LongSupplier;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.parsers.ParserConfigurationException;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;
import org.xml.sax.helpers.DefaultHandler;

/**
 * The volume of one TV, which the remote control channel does not tell: it comes from the renderer (UPnP). Where that
 * service is depends on the model, so three ways are tried and the one that works is kept: the description at the usual
 * port, the usual address without a description, and what the TV announces by SSDP. A TV without the service is asked a
 * few times, with a growing pause, and then only when the remote is used, with a growing rest. Any failure is only an
 * unknown volume.
 */
final class SamsungVolume {

    private static final String DESCRIPTION_PATH = "/dmr";
    private static final String CONTROL_PATH = "/upnp/control/RenderingControl1";
    private static final String SERVICE = "urn:schemas-upnp-org:service:RenderingControl:1";
    private static final Map<String, String> HEADERS = Map.of(
        "Content-Type",
        "text/xml; charset=\"utf-8\"",
        "SOAPACTION",
        "\"" + SERVICE + "#GetVolume\""
    );
    private static final String QUESTION =
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>" +
        "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" " +
        "s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body>" +
        "<u:GetVolume xmlns:u=\"" +
        SERVICE +
        "\"><InstanceID>0</InstanceID><Channel>Master</Channel></u:GetVolume>" +
        "</s:Body></s:Envelope>";

    private final InetAddress address;
    private final Http http;
    private final NetworkAccess network;
    private final SamsungOptions options;
    private final LongSupplier clock;
    final StillLevel level;
    /** Where the volume was read last. */
    private volatile URI control;
    private boolean worked;
    private int failures;
    private long retryAt = Long.MIN_VALUE;
    /** Not under the lock, which a reading holds while it waits for the TV. */
    private volatile boolean slept;
    private Long wokeAt;

    SamsungVolume(InetAddress address, Http http, NetworkAccess network, SamsungOptions options, LongSupplier clock) {
        this.address = address;
        this.http = http;
        this.network = network;
        this.options = options;
        this.clock = clock;
        level = new StillLevel(options.volumeStillReadings);
    }

    /** The last reading worked. */
    boolean known() {
        return control != null;
    }

    /** The TV is off or in standby, where the service may not answer: the next session starts the readings over. */
    void slept() {
        slept = true;
    }

    /** A new session: the service may be up by now, except on a TV already known, while on, not to have it. */
    synchronized void opened() {
        level.forgetKeys();
        long now = clock.getAsLong();
        boolean woke = slept && (wokeAt == null || now - wokeAt >= options.volumeWokeGapMs);
        slept = false;
        if (woke) {
            wokeAt = now;
        }
        if (worked || woke) {
            failures = 0;
        }
        if (failures < options.volumeRetryMs.length) {
            retryAt = Long.MIN_VALUE;
        }
    }

    /** From 0 to 100, or {@code null}. */
    synchronized Integer read() {
        Integer level = control == null ? null : level(control);
        if (level == null && (control != null || clock.getAsLong() >= retryAt)) {
            level = search();
        }
        return level;
    }

    /** The wait before another reading is worth it; {@code null} when none is due. */
    synchronized Long retryIn() {
        return control != null || failures == 0 || failures >= options.volumeRetryMs.length
            ? null
            : Math.max(0, retryAt - clock.getAsLong());
    }

    private Integer search() {
        control = null;
        URI renderer = URI.create("http://" + address.getHostAddress() + ":" + options.rendererPort);
        Integer level = readAt(described(renderer.resolve(DESCRIPTION_PATH)));
        if (level == null) {
            level = readAt(renderer.resolve(CONTROL_PATH));
        }
        if (level == null) {
            for (String location : Ssdp.locations(address, network, options)) {
                level = readAt(described(uri(null, location)));
                if (level != null) {
                    break;
                }
            }
        }
        if (level != null) {
            worked = true;
            failures = 0;
            return level;
        }
        long[] waits = options.volumeRetryMs;
        long[] rests = options.volumeRestMs;
        failures++;
        int rested = failures - waits.length;
        retryAt =
            clock.getAsLong() +
            (rested < 0 ? waits[failures - 1] : rests[worked ? 0 : Math.min(rested, rests.length - 1)]);
        return null;
    }

    private Integer readAt(URI place) {
        Integer level = place == null ? null : level(place);
        if (level != null) {
            control = place;
        }
        return level;
    }

    private Integer level(URI place) {
        if (!onThisTv(place)) {
            return null;
        }
        try {
            Http.Response answer = http.send(address, port(place), "POST", path(place), HEADERS, QUESTION);
            Document document = answer.ok() ? xml(answer.body()) : null;
            String level = document == null ? null : text(document.getDocumentElement(), "CurrentVolume");
            return level == null ? null : Math.max(0, Math.min(100, Integer.parseInt(level)));
        } catch (TvError | NumberFormatException e) {
            return null;
        }
    }

    /** The address of the volume service that the description at {@code place} gives, or {@code null}. */
    private URI described(URI place) {
        Document document = onThisTv(place) ? xml(http.get(address, port(place), path(place))) : null;
        if (document == null) {
            return null;
        }
        String base = text(document.getDocumentElement(), "URLBase");
        NodeList services = document.getElementsByTagNameNS("*", "service");
        for (int i = 0; i < services.getLength(); i++) {
            Element service = (Element) services.item(i);
            String url = text(service, "controlURL");
            if (SERVICE.equalsIgnoreCase(text(service, "serviceType")) && url != null) {
                return uri(base == null ? place : uri(null, base), url);
            }
        }
        return null;
    }

    /** What a description or an announcement says never leads to another device. */
    private boolean onThisTv(URI place) {
        return (
            place != null &&
            "http".equalsIgnoreCase(place.getScheme()) &&
            address.getHostAddress().equals(place.getHost())
        );
    }

    private static int port(URI place) {
        return place.getPort() < 0 ? 80 : place.getPort();
    }

    private static String path(URI place) {
        String path = place.getRawPath().isEmpty() ? "/" : place.getRawPath();
        return place.getRawQuery() == null ? path : path + "?" + place.getRawQuery();
    }

    private static URI uri(URI base, String text) {
        try {
            return base == null ? URI.create(text) : base.resolve(text);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static Document xml(String text) {
        // Neither answer has a document type, which is where entities are declared.
        if (text == null || text.contains("<!DOCTYPE")) {
            return null;
        }
        try {
            DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
            factory.setNamespaceAware(true);
            DocumentBuilder builder = factory.newDocumentBuilder();
            // The default handler prints the errors.
            builder.setErrorHandler(new DefaultHandler());
            return builder.parse(new InputSource(new StringReader(text)));
        } catch (ParserConfigurationException | SAXException | IOException e) {
            return null;
        }
    }

    private static String text(Element inside, String name) {
        NodeList elements = inside.getElementsByTagNameNS("*", name);
        String text = elements.getLength() == 0 ? "" : elements.item(0).getTextContent().trim();
        return text.isEmpty() ? null : text;
    }
}
