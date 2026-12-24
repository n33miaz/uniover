package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvPairing;
import java.net.InetAddress;
import java.util.Map;

/** The TV is asking whether to allow this phone. The certificate of the connection that got the "Allow" is remembered. */
final class AllowPairing implements TvPairing {

    private final RemoteChannel channel;
    private final InetAddress address;
    private final SamsungInfo info;
    private final PairAgain pairAgain;
    private final long waitMs;

    AllowPairing(RemoteChannel channel, InetAddress address, SamsungInfo info, PairAgain pairAgain, long waitMs) {
        this.channel = channel;
        this.address = address;
        this.info = info;
        this.pairAgain = pairAgain;
        this.waitMs = waitMs;
    }

    @Override
    public Method method() {
        return Method.ALLOW;
    }

    @Override
    public PairedTv finish(String code) throws TvError {
        RemoteChannel.Answer answer = channel.answer(waitMs);
        // The session that follows opens a connection of its own, with the token.
        channel.close();
        if (answer != RemoteChannel.Answer.ACCEPTED) {
            throw new TvError(TvError.PAIR_CLOSED);
        }
        String token = channel.token();
        if (token == null) {
            throw new TvError(TvError.FAILED);
        }
        pairAgain.remove(channel.certificate());
        PairedTv paired = new PairedTv(
            null,
            SamsungFamily.ID,
            info.name(),
            address.getHostAddress(),
            info.mac(),
            Map.of(PairedTv.CERTIFICATE, channel.certificate(), SamsungFamily.TOKEN, token)
        );
        return info.device() == null ? paired : paired.with(SamsungFamily.DEVICE, info.device());
    }

    @Override
    public void close() {
        channel.close();
    }
}
