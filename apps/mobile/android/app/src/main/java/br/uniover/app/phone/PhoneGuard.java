package br.uniover.app.phone;

import com.getcapacitor.Bridge;
import java.util.Set;

/** The checks every plugin of the app shares. {@code MainActivity} hands them over; until then, nothing passes. */
public interface PhoneGuard {
    PhoneGuard CLOSED = new PhoneGuard() {
        @Override
        public boolean isOriginBound(Bridge bridge) {
            return false;
        }

        @Override
        public boolean isSafeName(String name) {
            return false;
        }

        @Override
        public String allowedType(String mimeType, Set<String> allowed) {
            return null;
        }
    };

    boolean isOriginBound(Bridge bridge);

    boolean isSafeName(String name);

    /** The type without its parameters, or {@code null} when it is not one of {@code allowed}. */
    String allowedType(String mimeType, Set<String> allowed);
}
