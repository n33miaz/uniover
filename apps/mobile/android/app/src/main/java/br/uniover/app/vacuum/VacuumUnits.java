package br.uniover.app.vacuum;

import br.uniover.app.seal.CodeWindow;
import br.uniover.app.seal.KeySeal;
import br.uniover.app.tv.core.Futures;
import br.uniover.app.tv.core.HomeUnits;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.function.LongSupplier;

/** The robot vacuums of the last search and the ones this phone connected. */
final class VacuumUnits extends HomeUnits {

    private interface Work {
        List<Control> on(PairedTv robot) throws TvError;
    }

    private final VacuumFamily family;

    VacuumUnits(VacuumFamily family, PairedTvs units, NetworkAccess network, VacuumLimits limits, LongSupplier clock) {
        super(family, units, network, limits, clock);
        this.family = family;
    }

    CompletableFuture<List<FoundRobot>> search() {
        return search((id, seen) ->
            new FoundRobot(id, family.id(), seen.name(), seen.data().get(VacuumFamily.VERSION), family.knows(robot(seen)))
        );
    }

    private PairedTv robot(Seen seen) {
        return new PairedTv(null, family.id(), seen.name(), seen.address().getHostAddress(), null, seen.data());
    }

    CompletableFuture<PairedTv> connect(String foundId, String key) {
        if (!family.isKey(key)) {
            return Futures.failed(new TvError(TvError.INVALID));
        }
        return connect(foundId, seen -> family.connect(robot(seen), key));
    }

    /** As {@link #connect(String, String)}, with the key that the maker of the platform gives to the project of the person. */
    CompletableFuture<PairedTv> connectByProject(String foundId, String region, String accessId, String accessSecret) {
        return connect(foundId, seen -> {
            PairedTv found = robot(seen);
            return family.connect(found, family.fetchKey(found, region, accessId, accessSecret));
        });
    }

    CompletableFuture<List<Control>> read(String id) {
        return reach(id, family::read);
    }

    CompletableFuture<List<Control>> command(String id, String control, Object value) {
        return reach(id, robot -> family.command(robot, control, value));
    }

    /**
     * The key of a robot sealed to one PC, after {@code window} heard its code. The window shows the name that this phone keeps for
     * the robot. The robot is looked for again then: nothing keeps its key while the window is open. It may have been forgotten, or
     * be another one under the same id, which nobody saw: {@link TvError#NOT_PAIRED}. No {@code seal} is busy, so a second one is
     * not refused.
     */
    CompletableFuture<String> giveKey(String id, KeySeal seal, CodeWindow.Request window) {
        return alone(seal, () -> {
            shown();
            Robot shown = givable(id);
            window.ask(seal, shown.name());
            PairedTv now = unit(id);
            if (!shown.equals(seen(now))) {
                throw new TvError(TvError.NOT_PAIRED);
            }
            return seal.seal(family.forPc(now));
        });
    }

    /** What makes a robot the one that the person saw. The address and the key are not here: both may change. */
    private record Robot(String family, String name, String identity) {}

    private Robot seen(PairedTv robot) {
        return new Robot(robot.family(), robot.name(), family.identity(robot));
    }

    /** Refuses, before any window, a robot whose key cannot be given now. */
    private Robot givable(String id) throws TvError {
        PairedTv robot = unit(id);
        family.forPc(robot);
        return seen(robot);
    }

    /**
     * A robot that did not answer at its address, or a device there with another key, may only mean that the robot has another
     * address: it is asked again there and nowhere else. Neither of the two sent a command, so it still goes only once.
     */
    private CompletableFuture<List<Control>> reach(String id, Work work) {
        return alone(id, () -> {
            PairedTv robot = unit(id);
            present();
            try {
                return work.on(robot);
            } catch (TvError e) {
                if (!TvError.UNREACHABLE.equals(e.code) && !TvError.NOT_PAIRED.equals(e.code)) {
                    throw e;
                }
                PairedTv now = announced(robot);
                if (now.equals(robot)) {
                    throw e;
                }
                List<Control> answer = work.on(now);
                // Only after an answer: anyone in the network can announce the id of a robot.
                change(id, kept -> kept.withAddress(now.address()));
                return answer;
            }
        });
    }

    /** The robot with the address and the version that it announces now; the same one when nothing was heard of it. */
    private PairedTv announced(PairedTv robot) {
        try {
            Seen seen = lookFor(robot);
            PairedTv now = seen == null ? robot : robot.withAddress(seen.address().getHostAddress());
            for (Map.Entry<String, String> said : seen == null ? Map.<String, String>of().entrySet() : seen.data().entrySet()) {
                now = now.with(said.getKey(), said.getValue());
            }
            return now;
        } catch (TvError e) {
            // The search could not listen, which says nothing of the robot.
            return robot;
        }
    }
}
