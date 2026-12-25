package br.uniover.app.tv.core;

import java.util.HashMap;
import java.util.Map;

/** A TV that accepted this phone. {@code data} is what its family needs to find it again (a fingerprint, a token). */
public record PairedTv(String id, String family, String name, String address, String mac, Map<String, String> data) {

    /** SHA-256 of the certificate the TV must show: the one its pairing proved or, without it, of the first session. */
    public static final String CERTIFICATE = "certificate";

    public PairedTv with(String key, String value) {
        Map<String, String> next = new HashMap<>(data);
        next.put(key, value);
        return new PairedTv(id, family, name, address, mac, next);
    }

    public PairedTv without(String key) {
        Map<String, String> next = new HashMap<>(data);
        next.remove(key);
        return new PairedTv(id, family, name, address, mac, next);
    }

    public PairedTv withMac(String newMac) {
        return new PairedTv(id, family, name, address, newMac, data);
    }

    public PairedTv withAddress(String newAddress) {
        return new PairedTv(id, family, name, newAddress, mac, data);
    }

    PairedTv withId(String newId) {
        return new PairedTv(newId, family, name, address, mac, data);
    }

    @Override
    public String toString() {
        return "PairedTv[" + family + "]";
    }
}
