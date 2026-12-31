package br.uniover.app.climate;

import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.TvError;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;

/** A network of one address of the loopback interface. As the one of a unit, that address is also its gateway. */
public final class FakeAccess implements UnitNetwork {

    public volatile LocalNetwork network;
    public volatile TvError refusal;
    public volatile int joins;
    public volatile int releases;

    public FakeAccess(InetAddress unit) {
        network = new LocalNetwork(unit, 32, List.of(unit));
    }

    @Override
    public LocalNetwork current() {
        return network;
    }

    @Override
    public NetworkAccess snapshot() {
        return network == null ? null : this;
    }

    @Override
    public void bind(Socket socket) {}

    @Override
    public void bind(DatagramSocket socket) {}

    @Override
    public void join(long waitMs) throws TvError {
        joins++;
        if (refusal != null) {
            throw refusal;
        }
    }

    @Override
    public void release() {
        releases++;
    }
}
