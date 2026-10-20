#pragma once
// NexoraAuxPolicy — the AUX cloud client's error classification, login backoff
// and session-recovery decisions, as pure functions with no Arduino
// dependencies. Kept apart from NexoraAuxCloud.cpp so the rules can be unit
// tested on the host (firmware/test/aux_policy_test.cpp).
//
// Recovery when a command is rejected (nexoraAuxOnRejection):
//
//   looks like an     unresolved     session age      backoff    action
//   auth problem?     rejections*                     pending
//   ───────────────   ────────────   ──────────────   ────────   ──────────────────────────────────────
//   no                —              —                —          None — caller's own handling
//                                                                (device / network / rate limit …)
//   yes               > 0            —                —          BackOff — logging in didn't cure it last
//                                                                time either; count another rejection
//   yes               0              < MIN_AGE (60 s) —          BackOff — a login that young won't be
//                                                                cured by another one
//   yes               0              ≥ MIN_AGE        yes        Wait — drop the session; the next login
//                                                                happens once the backoff ends
//   yes               0              ≥ MIN_AGE        no         Relogin, retry the command once (a retry
//                                                                rejected again counts a rejection)
//
//   * rejections since the last command that got through — except that they
//     are treated as 0 once they're stale: the current session was obtained
//     after the last rejection and has been in use for at least BACKOFF_MAX
//     without being rejected. Otherwise one past outage would make a much
//     later, ordinary expiry back off (and drop the command) instead of
//     re-logging in. The count itself is kept for sizing the backoff, so if
//     that re-login is rejected too, the wait picks up where it left off.
//
// So a session that simply expired (an old one, the last command fine)
// always recovers on the next command, while a rejection that logging in
// can't fix costs one login per backoff step.
//
// "Looks like an auth problem" (nexoraAuxSuspectsSession): a known
// session-expired status code, any status code we don't recognise, or an HTTP
// 401/403 that carries no status code. A bare 403 might also be a WAF/geo
// block — treating it as a possibly dead session is safe because the re-login
// it allows is rate-limited by the table above.
//
// Backoff (nexoraAuxBackoffMs): after N consecutive failures — failed logins
// plus unresolved rejections — wait MIN << (N-1), capped at MAX; at least 60 s
// when rate-limited; a flat 30 min for rejected credentials. Failed logins are
// forgotten when a login succeeds, rejections only when a *command* gets
// through — so a rejection that logging in can't fix keeps escalating and
// settles at one login per MAX (5 min) rather than one per command.
#include <stdint.h>
#include <stddef.h>

// Renew the login this long after it was obtained, before the cloud expires it.
// The real lifetime isn't documented; reactive re-login covers us if it's shorter.
#ifndef NEXORA_AUX_SESSION_REFRESH_MS
#define NEXORA_AUX_SESSION_REFRESH_MS (6UL * 60UL * 60UL * 1000UL)
#endif

// A session rejected younger than this isn't treated as expired (see above).
#ifndef NEXORA_AUX_SESSION_MIN_AGE_MS
#define NEXORA_AUX_SESSION_MIN_AGE_MS 60000UL
#endif

// Login retry backoff: doubles from MIN up to MAX after consecutive failures.
#ifndef NEXORA_AUX_BACKOFF_MIN_MS
#define NEXORA_AUX_BACKOFF_MIN_MS 5000UL
#endif
#ifndef NEXORA_AUX_BACKOFF_MAX_MS
#define NEXORA_AUX_BACKOFF_MAX_MS (5UL * 60UL * 1000UL)
#endif
// Rejected credentials won't fix themselves — retry rarely.
#ifndef NEXORA_AUX_BAD_CREDS_BACKOFF_MS
#define NEXORA_AUX_BAD_CREDS_BACKOFF_MS (30UL * 60UL * 1000UL)
#endif

enum class NexoraAuxResult : uint8_t {
    Ok,
    NotReady,        // no session yet (still starting, waiting for NTP)
    SessionExpired,  // cloud rejected the login session
    BadCredentials,  // wrong email/password
    RateLimited,
    DeviceError,     // AC offline / command rejected by the unit
    NetworkError,    // no route, TLS/HTTP transport failure
    ServerError,     // anything else the cloud returned
};

enum class NexoraAuxAction : uint8_t { None, BackOff, Wait, Relogin };

namespace nexora_aux_detail {
// Cloud `status` codes, grouped as the ha-aux-cloud project catalogues them
// (custom_components/aux_cloud/api/errors.py). 0 is success.
static const int SESSION_EXPIRED_CODES[] = { -30129, -1000, -1009, -1012, -3003, -49009, 10011 };
static const int BAD_CREDENTIAL_CODES[]  = { -1006, -1008, -1020, -1033, -1035, -1037 };
static const int RATE_LIMIT_CODES[]      = { -2001, -1036 };
static const int NETWORK_CODES[]         = { -3004, -3006, -3114, -4000, -4013, -4037,
                                             -4038, -4041, -49001 };
static const int DEVICE_CODES[]          = { -49025, -3, -7, -3103, -3118, -4012, -4028,
                                             -4044, -4045, -4046 };
static const int SERVER_CODES[]          = { -1099, -3005, -49002 };

template <size_t N>
inline bool inSet(const int (&set)[N], int v) {
    for (size_t i = 0; i < N; i++) if (set[i] == v) return true;
    return false;
}
} // namespace nexora_aux_detail

// HTTP status → result. Negative codes are HTTPClient transport errors.
inline NexoraAuxResult nexoraAuxClassifyHttp(int code) {
    if (code >= 200 && code < 300)              return NexoraAuxResult::Ok;
    if (code == 401)                            return NexoraAuxResult::SessionExpired;
    if (code == 429)                            return NexoraAuxResult::RateLimited;
    if (code < 0 || code == 408 || code == 425) return NexoraAuxResult::NetworkError;
    return NexoraAuxResult::ServerError;        // incl. 403 — see nexoraAuxSuspectsSession
}

// Cloud `status` code → result (0 = success).
inline NexoraAuxResult nexoraAuxClassifyStatus(int status) {
    using namespace nexora_aux_detail;
    if (status == 0)                         return NexoraAuxResult::Ok;
    if (inSet(SESSION_EXPIRED_CODES, status)) return NexoraAuxResult::SessionExpired;
    if (inSet(BAD_CREDENTIAL_CODES, status))  return NexoraAuxResult::BadCredentials;
    if (inSet(RATE_LIMIT_CODES, status))      return NexoraAuxResult::RateLimited;
    if (inSet(NETWORK_CODES, status))         return NexoraAuxResult::NetworkError;
    if (inSet(DEVICE_CODES, status))          return NexoraAuxResult::DeviceError;
    return NexoraAuxResult::ServerError;
}

// Whether a failed command might be down to a dead session. `status` is the
// cloud status code in the response (0 if none / unparseable).
inline bool nexoraAuxSuspectsSession(int httpCode, int status) {
    using namespace nexora_aux_detail;
    if (status != 0) {
        if (inSet(SESSION_EXPIRED_CODES, status)) return true;
        // A code we know means something else isn't about the session …
        if (nexoraAuxClassifyStatus(status) != NexoraAuxResult::ServerError) return false;
        if (inSet(SERVER_CODES, status)) return false;
        return true;                         // … one we've never seen might be.
    }
    return httpCode == 401 || httpCode == 403;
}

// How long to wait before the next login after `failures` consecutive failures.
inline uint32_t nexoraAuxBackoffMs(NexoraAuxResult r, uint8_t failures) {
    if (r == NexoraAuxResult::BadCredentials) return NEXORA_AUX_BAD_CREDS_BACKOFF_MS;
    uint8_t shift = failures <= 1 ? 0 : (failures - 1 > 10 ? 10 : failures - 1);
    uint32_t wait = NEXORA_AUX_BACKOFF_MIN_MS << shift;
    if (wait > NEXORA_AUX_BACKOFF_MAX_MS) wait = NEXORA_AUX_BACKOFF_MAX_MS;
    if (r == NexoraAuxResult::RateLimited && wait < 60000UL) wait = 60000UL;
    return wait;
}

// What to do about a rejected command (the table at the top of this file).
// `sinceLastRejectionMs` is the time since the last counted rejection (ignored
// while `rejections` is 0).
inline bool nexoraAuxRejectionsStale(uint32_t sessionAgeMs, uint32_t sinceLastRejectionMs) {
    return sessionAgeMs < sinceLastRejectionMs && sessionAgeMs >= NEXORA_AUX_BACKOFF_MAX_MS;
}

inline NexoraAuxAction nexoraAuxOnRejection(bool suspectsSession, uint8_t rejections,
                                            uint32_t sessionAgeMs, bool backingOff,
                                            uint32_t sinceLastRejectionMs) {
    if (!suspectsSession)                              return NexoraAuxAction::None;
    if (rejections > 0 && !nexoraAuxRejectionsStale(sessionAgeMs, sinceLastRejectionMs))
                                                       return NexoraAuxAction::BackOff;
    if (sessionAgeMs < NEXORA_AUX_SESSION_MIN_AGE_MS)  return NexoraAuxAction::BackOff;
    if (backingOff)                                    return NexoraAuxAction::Wait;
    return NexoraAuxAction::Relogin;
}
