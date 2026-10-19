// Host-side tests for NexoraAuxPolicy.h — the AUX cloud client's error
// classification, backoff and session-recovery rules. No board needed:
//
//   firmware/test/run_host_tests.sh
//
// Besides the pure functions, a small model of the worker + NexoraAuxCloud::_send
// (same decisions, simulated clock) checks the two properties that matter:
// an expired session always recovers, and a rejection a login can't cure
// never turns into a login storm.
#include "../library/NexoraDevice/src/NexoraAuxPolicy.h"
#include <cstdio>
#include <cstdlib>

static int g_failed = 0;
#define CHECK(cond) do { if (!(cond)) { std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); g_failed++; } } while (0)

using R = NexoraAuxResult;
using A = NexoraAuxAction;

static void classification() {
    CHECK(nexoraAuxClassifyHttp(200) == R::Ok);
    CHECK(nexoraAuxClassifyHttp(401) == R::SessionExpired);
    CHECK(nexoraAuxClassifyHttp(403) == R::ServerError);
    CHECK(nexoraAuxClassifyHttp(429) == R::RateLimited);
    CHECK(nexoraAuxClassifyHttp(-1)  == R::NetworkError);   // HTTPC_ERROR_CONNECTION_REFUSED
    CHECK(nexoraAuxClassifyHttp(503) == R::ServerError);

    CHECK(nexoraAuxClassifyStatus(0)      == R::Ok);
    CHECK(nexoraAuxClassifyStatus(-30129) == R::SessionExpired);
    CHECK(nexoraAuxClassifyStatus(10011)  == R::SessionExpired);
    CHECK(nexoraAuxClassifyStatus(-1006)  == R::BadCredentials);
    CHECK(nexoraAuxClassifyStatus(-1036)  == R::RateLimited);
    CHECK(nexoraAuxClassifyStatus(-3)     == R::DeviceError);
    CHECK(nexoraAuxClassifyStatus(-4000)  == R::NetworkError);
    CHECK(nexoraAuxClassifyStatus(-12345) == R::ServerError);
}

static void suspicion() {
    CHECK( nexoraAuxSuspectsSession(200, -1000));   // known session code
    CHECK( nexoraAuxSuspectsSession(403, 0));       // bare 403
    CHECK( nexoraAuxSuspectsSession(401, 0));
    CHECK( nexoraAuxSuspectsSession(200, -12345));  // never-seen code
    CHECK(!nexoraAuxSuspectsSession(200, -3));      // AC offline
    CHECK(!nexoraAuxSuspectsSession(200, -49002));  // known server error
    CHECK(!nexoraAuxSuspectsSession(403, -1036));   // rate limit, even on a 403
    CHECK(!nexoraAuxSuspectsSession(503, 0));
    CHECK(!nexoraAuxSuspectsSession(-1, 0));
}

static void backoff() {
    CHECK(nexoraAuxBackoffMs(R::ServerError, 1) == 5000);
    CHECK(nexoraAuxBackoffMs(R::ServerError, 2) == 10000);
    CHECK(nexoraAuxBackoffMs(R::ServerError, 4) == 40000);
    CHECK(nexoraAuxBackoffMs(R::ServerError, 30) == NEXORA_AUX_BACKOFF_MAX_MS);
    CHECK(nexoraAuxBackoffMs(R::RateLimited, 1) == 60000);
    CHECK(nexoraAuxBackoffMs(R::BadCredentials, 1) == NEXORA_AUX_BAD_CREDS_BACKOFF_MS);
}

static void recoveryTable() {
    const uint32_t H = 3600000;
    CHECK(nexoraAuxOnRejection(false, 0, H,     false, 0) == A::None);
    CHECK(nexoraAuxOnRejection(true,  1, 30000, false, 60000) == A::BackOff);   // recent rejection
    CHECK(nexoraAuxOnRejection(true,  1, H,     false, 60000) == A::BackOff);   // session predates it
    CHECK(nexoraAuxOnRejection(true,  1, H,     false, 2 * H) == A::Relogin);   // stale: session outlived it
    CHECK(nexoraAuxOnRejection(true,  1, H,     true,  2 * H) == A::Wait);
    CHECK(nexoraAuxOnRejection(true,  1, NEXORA_AUX_BACKOFF_MAX_MS - 1, false, 2 * H) == A::BackOff);
    CHECK(nexoraAuxOnRejection(true,  0, 10000, false, 0) == A::BackOff);
    CHECK(nexoraAuxOnRejection(true,  0, 10000, true,  0) == A::BackOff);
    CHECK(nexoraAuxOnRejection(true,  0, H,     true,  0) == A::Wait);
    CHECK(nexoraAuxOnRejection(true,  0, H,     false, 0) == A::Relogin);
}

// ── Model of NexoraAuxCloud + the generated worker ──────────────────────────
struct Model {
    uint32_t now = 0;
    bool     ready = false;
    uint32_t sessionAt = 0, nextAttempt = 0, rejectedAt = 0;
    uint8_t  rejections = 0;          // logins always succeed in this model
    int      logins = 0;
    bool   (*cloudAccepts)(const Model&) = nullptr;   // does sdkcontrol accept the session?

    bool backingOff() const { return (int32_t)(nextAttempt - now) > 0; }
    void rejected(R r) {
        ready = false; if (rejections < 30) rejections++; rejectedAt = now;
        nextAttempt = now + nexoraAuxBackoffMs(r, rejections);
    }
    void connect()    { logins++; ready = true; sessionAt = now; nextAttempt = now; }
    bool ensureSession() {
        bool stale = ready && now - sessionAt >= NEXORA_AUX_SESSION_REFRESH_MS;
        if (ready && !stale) return true;
        if (backingOff()) return ready;
        connect();
        return ready;
    }
    bool sendOnce() { return cloudAccepts(*this); }   // a rejection is a bare 403
    bool send() {
        if (!ensureSession()) return false;
        bool ok = sendOnce();
        if (!ok) {
            switch (nexoraAuxOnRejection(nexoraAuxSuspectsSession(403, 0), rejections,
                                         now - sessionAt, backingOff(), now - rejectedAt)) {
                case A::BackOff: rejected(R::ServerError); return false;
                case A::Wait:    ready = false; return false;
                case A::Relogin:
                    ready = false; connect(); ok = sendOnce();
                    if (!ok) rejected(R::ServerError);
                    break;
                case A::None: break;
            }
        }
        if (ok) rejections = 0;
        return ok;
    }
    // The worker: a command is retried every 5 s for up to 2 min; idle wake every 30 s.
    bool tap() {
        uint32_t start = now;
        for (;;) {
            if (send()) return true;
            now += 5000;
            if (now - start >= 120000) return false;
        }
    }
    void idle(uint32_t ms) { for (uint32_t end = now + ms; now < end; now += 30000) ensureSession(); }
};

static bool alwaysReject(const Model&) { return false; }
// The cloud expires a session an hour after it was issued.
static bool expiresAfterAnHour(const Model& m) { return m.now - m.sessionAt < 3600000; }

static void expiredSessionRecovers() {
    Model m; m.cloudAccepts = expiresAfterAnHour;
    m.now = 1000;                 // boot
    CHECK(m.tap());
    CHECK(m.logins == 1);
    m.idle(2 * 3600000UL);        // two idle hours (no proactive renewal before 6 h)
    uint32_t t = m.now;
    CHECK(m.tap());               // rejected → re-login → retried → works
    CHECK(m.now == t);            // on the first attempt, not after a backoff
    CHECK(m.logins == 2);
    CHECK(m.rejections == 0);
    m.idle(5 * 3600000UL);        // and again, much later: proactive renewal at 6 h
    CHECK(m.tap());
    CHECK(m.rejections == 0);
}

// Rejects everything during [outageFrom, outageTo); otherwise sessions last an hour.
static uint32_t outageFrom = 0, outageTo = 0;
static bool outageThenHourly(const Model& m) {
    if (m.now >= outageFrom && m.now < outageTo) return false;
    return m.now - m.sessionAt < 3600000;
}

// An outage that ended long ago mustn't slow down a later, ordinary expiry.
static void pastOutageDoesNotDelayExpiry() {
    Model m; m.cloudAccepts = outageThenHourly;
    m.now = 1000;
    CHECK(m.tap());
    outageFrom = m.now + 60000; outageTo = outageFrom + 30 * 60000UL;
    m.idle(60000);
    while (m.now < outageTo) { m.tap(); m.idle(60000); }   // tapping through a 30-min outage
    CHECK(m.rejections > 0);                               // and none of it got through
    m.idle(90 * 60000UL);                                  // cloud fine again; no taps for 1.5 h
    uint32_t t = m.now;
    int before = m.logins;
    CHECK(m.tap());                                        // session expired meanwhile
    CHECK(m.now == t);                                     // recovered on the first attempt
    CHECK(m.logins - before == 1);
    CHECK(m.rejections == 0);
}

static void rejectionDoesNotStorm() {
    Model m; m.cloudAccepts = alwaysReject;
    m.now = 1000;
    CHECK(!m.tap());
    std::printf("  always-403: %d logins during one 2-min tap\n", m.logins);
    CHECK(m.logins <= 6);

    // Keep tapping (every minute between retries) for an hour while the cloud keeps rejecting.
    int before = m.logins;
    uint32_t hourEnd = m.now + 3600000UL;
    while (m.now < hourEnd) { m.tap(); m.idle(60000); }
    int perHour = m.logins - before;
    std::printf("  always-403: %d logins over the next hour of taps\n", perHour);
    CHECK(perHour <= 3600000 / (int)NEXORA_AUX_BACKOFF_MAX_MS + 2);

    // Taps spaced out so each finds a session that outlived the last rejection
    // (the stale-rejections path): still about one login per backoff step.
    before = m.logins;
    hourEnd = m.now + 3600000UL;
    while (m.now < hourEnd) { m.tap(); m.idle(8 * 60000UL); }
    perHour = m.logins - before;
    std::printf("  always-403: %d logins over an hour of taps 10 min apart\n", perHour);
    CHECK(perHour <= 2 * (3600000 / (int)NEXORA_AUX_BACKOFF_MAX_MS) + 2);
}

int main() {
    classification();
    suspicion();
    backoff();
    recoveryTable();
    expiredSessionRecovers();
    pastOutageDoesNotDelayExpiry();
    rejectionDoesNotStorm();
    if (g_failed) { std::printf("%d check(s) failed\n", g_failed); return 1; }
    std::printf("aux policy: all checks passed\n");
    return 0;
}
