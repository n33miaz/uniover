package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.net.InetAddress;
import java.util.List;
import org.junit.Test;

public class AddressRulesTest {

    private static final LocalNetwork HOME = network("192.168.40.23", 24, "192.168.40.1");

    static LocalNetwork network(String own, int prefix, String gateway) {
        return new LocalNetwork(ip(own), prefix, List.of(ip(gateway)));
    }

    static InetAddress ip(String literal) {
        try {
            return InetAddress.getByName(literal);
        } catch (java.net.UnknownHostException e) {
            throw new AssertionError(e);
        }
    }

    private static boolean allowed(String address) {
        return AddressRules.allows(ip(address), HOME);
    }

    @Test
    public void acceptsAnotherDeviceOfTheCurrentNetwork() {
        assertTrue(allowed("192.168.40.50"));
        assertTrue(allowed("192.168.40.254"));
        assertTrue(AddressRules.allows(ip("10.1.200.9"), network("10.1.2.3", 16, "10.1.0.1")));
        assertTrue(AddressRules.allows(ip("172.31.0.9"), network("172.31.0.3", 24, "172.31.0.1")));
    }

    @Test
    public void refusesEveryOtherAddress() {
        for (String address : new String[] {
            "8.8.8.8", "127.0.0.1", "0.0.0.0", "169.254.10.10", "224.0.0.251", "255.255.255.255", "192.168.40.1",
            "192.168.41.50", "10.0.0.5", "172.32.0.9", "100.64.0.9", "192.168.40.0", "192.168.40.255",
            "192.168.40.23", "::1", "fe80::1", "fd00::50", "2001:db8::1",
        }) {
            assertFalse(address, allowed(address));
        }
    }

    @Test
    public void refusesEverythingWithoutAPrivateNetwork() {
        assertFalse(AddressRules.allows(ip("192.168.40.50"), null));
        assertFalse(AddressRules.allows(ip("8.8.8.9"), network("8.8.8.7", 24, "8.8.8.1")));
        assertFalse(AddressRules.allows(ip("100.64.0.9"), network("100.64.0.3", 24, "100.64.0.1")));
    }

    @Test
    public void searchesAtMostA24AndOnlyAllowedAddresses() {
        List<InetAddress> hosts = AddressRules.searchable(network("10.1.2.3", 16, "10.1.2.1"));
        assertEquals(254, hosts.size());
        assertTrue(hosts.contains(ip("10.1.2.254")));
        assertFalse(hosts.contains(ip("10.1.2.3")));
        assertFalse(hosts.contains(ip("10.1.2.1")));
        assertFalse(hosts.contains(ip("10.1.3.4")));
        assertEquals(4, AddressRules.searchable(network("192.168.40.2", 29, "192.168.40.1")).size());
        assertTrue(AddressRules.searchable(null).isEmpty());
    }

    @Test
    public void broadcastsOnlyWhenTheWholeSubnetIsPrivate() {
        assertNull("holds 172.0.0.0 to 172.15.255.255", AddressRules.broadcast(network("172.16.1.9", 11, "172.16.0.1")));
        assertNull(AddressRules.broadcast(network("10.1.2.3", 7, "10.1.0.1")));
        assertNull(AddressRules.broadcast(network("192.168.40.23", 15, "192.168.40.1")));
        assertEquals(ip("172.31.255.255"), AddressRules.broadcast(network("172.16.1.9", 12, "172.16.0.1")));
        assertEquals(ip("172.16.1.255"), AddressRules.broadcast(network("172.16.1.9", 24, "172.16.1.1")));
        assertEquals(ip("10.255.255.255"), AddressRules.broadcast(network("10.1.2.3", 8, "10.1.0.1")));
        assertEquals(ip("192.168.255.255"), AddressRules.broadcast(network("192.168.40.23", 16, "192.168.40.1")));
    }
}
