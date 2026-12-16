/*
 * C interface to the ForgeSworn navigation core (navigation/core/src/ffi.rs).
 *
 * Inputs are UTF-8 byte ranges, usually JSON; an empty range may pass NULL.
 * Outputs are owned NavBuffers of UTF-8 JSON, released with nav_buffer_free.
 * A failed call returns {"error":"..."}. A constructor that fails returns
 * NULL; call nav_error on the same thread, straight away, for the reason.
 *
 * Handles are not thread-safe. Use each plan, trip, session and directory from one
 * thread at a time, and free it exactly once. The core performs no I/O and
 * reads no clock: times are milliseconds since the Unix epoch.
 *
 * navigation/scripts/native-abi.mjs checks these declarations against the
 * Rust exports.
 */
#ifndef FORGESWORN_NAV_H
#define FORGESWORN_NAV_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct NavBuffer {
  uint8_t *ptr;
  size_t len;
} NavBuffer;

typedef struct NavPlan NavPlan;
typedef struct NavTrip NavTrip;
typedef struct NavSession NavSession;
typedef struct NavTowns NavTowns;
typedef struct NavDirectory NavDirectory;

uint8_t *nav_alloc(size_t len);
void nav_dealloc(uint8_t *ptr, size_t len);
void nav_buffer_free(NavBuffer *buf);
NavBuffer *nav_error(void);

/* Router body for {from, to, mode, avoid?, alternates?}. */
NavBuffer *nav_route_request(const uint8_t *ptr, size_t len);

/* Decode a router response for the request that produced it. */
NavPlan *nav_plan_new(const uint8_t *request_ptr, size_t request_len, const uint8_t *response_ptr, size_t response_len);
NavBuffer *nav_plan_summary(const NavPlan *plan);
/* stage: 0 first walk, 2 final walk. The walking request {from, to, mode} for
 * nav_route_request, or {"error":...} when that walk cannot be checked. */
NavBuffer *nav_plan_walk_request(const NavPlan *plan, uint32_t index, uint32_t stage);
/* Check the router's answer to that request; on success the walk joins the
 * option and the updated summary is returned. */
NavBuffer *nav_plan_walk(NavPlan *plan, uint32_t index, uint32_t stage, const uint8_t *ptr, size_t len);
/* source: 0 Wales, 1 Scotland. */
NavBuffer *nav_plan_traffic(const NavPlan *plan, const uint8_t *ptr, size_t len, double now_ms, uint32_t source);
/* ptr: the destination's name as plain UTF-8 text. */
NavBuffer *nav_plan_journey(const NavPlan *plan, uint32_t index, const uint8_t *ptr, size_t len);
void nav_plan_free(NavPlan *plan);

/* A trip with stops: each leg planned on its own (nav_route_request, then
 * nav_plan_new), its chosen option copied in with nav_trip_set. At most five
 * legs, all by one mode; leg == the number of legs appends, a lower one
 * replaces. nav_trip_set replies with the summary for no stays.
 * stays: a JSON array of whole minutes, 0 to 120, one between each pair of
 * legs. names: a JSON array of each leg's destination name. */
NavTrip *nav_trip_new(void);
NavBuffer *nav_trip_set(NavTrip *trip, uint32_t leg, const NavPlan *plan, uint32_t index);
NavBuffer *nav_trip_summary(const NavTrip *trip, const uint8_t *ptr, size_t len);
/* The planner's saved trip {version: 2, index, stays, parts}, checked as
 * nav_guide_open_part checks it. */
NavBuffer *nav_trip_record(const NavTrip *trip, const uint8_t *names_ptr, size_t names_len, const uint8_t *stays_ptr, size_t stays_len, uint32_t index);
/* The totals and leg times of a saved trip, in nav_trip_summary's shape,
 * reckoned from the saved parts and the record's stays. */
NavBuffer *nav_trip_saved_summary(const uint8_t *ptr, size_t len);
void nav_trip_free(NavTrip *trip);

/* Follow a saved journey (JSON from nav_plan_journey): its road, or with
 * nav_guide_open one stage (0 first walk, 1 road, 2 final walk). */
NavSession *nav_guide_new(const uint8_t *ptr, size_t len);
NavSession *nav_guide_open(const uint8_t *ptr, size_t len, uint32_t stage);
/* Check a whole saved trip with stops (from nav_trip_record), then follow
 * one stage of one part. nav_guide_open refuses such a trip. */
NavSession *nav_guide_open_part(const uint8_t *ptr, size_t len, uint32_t part, uint32_t stage);
NavBuffer *nav_guide_info(const NavSession *session);
/* The request for a new route for this stage from a position, and the
 * router's answer to it followed in place when it still fits the journey. */
NavBuffer *nav_guide_reroute(const NavSession *session, double lat, double lon);
NavBuffer *nav_guide_replace(NavSession *session, const uint8_t *request_ptr, size_t request_len, const uint8_t *response_ptr, size_t response_len);
NavBuffer *nav_guide_fix(NavSession *session, double lat, double lon, double accuracy, double time_ms);
void nav_guide_reset(NavSession *session);
void nav_guide_free(NavSession *session);

/* The fixed town directory; ptr: plain UTF-8 query text for searches. */
NavTowns *nav_towns_new(const uint8_t *ptr, size_t len);
NavBuffer *nav_towns_search(const NavTowns *towns, const uint8_t *ptr, size_t len);
void nav_towns_free(NavTowns *towns);

/* The town directory (JSON rows) with a landmark list (JSON rows) and a
 * street index (uncompressed RVS1); either list may be empty. complete is
 * false for the bundled landmark and town-centre street subsets, true for the
 * planner's full venue and street lists. Searches take
 * {"text":"...","near":{"lat":..,"lon":..}}, near optional, and run on the
 * device. */
NavDirectory *nav_directory_new(const uint8_t *towns_ptr, size_t towns_len, const uint8_t *landmarks_ptr, size_t landmarks_len, const uint8_t *streets_ptr, size_t streets_len, bool complete);
NavBuffer *nav_directory_search(const NavDirectory *directory, const uint8_t *ptr, size_t len);
void nav_directory_free(NavDirectory *directory);

/* ptr: plain UTF-8 query text. */
NavBuffer *nav_postcode_area(const uint8_t *ptr, size_t len);
/* ptr: a route as [[lat,lon],...]. Returns the map squares to fetch, [[z,x,y],...], coarse levels first. */
NavBuffer *nav_map_corridor(const uint8_t *ptr, size_t len);
/* ptr: one step of the follow camera as JSON (speed, course, route, mode, ahead, now, reduced, state); returns {bearing, zoom, state}. */
NavBuffer *nav_map_follow(const uint8_t *ptr, size_t len);
NavBuffer *nav_pairing(const uint8_t *ptr, size_t len, bool loopback);
NavBuffer *nav_postcode_match(const uint8_t *pack_ptr, size_t pack_len, const uint8_t *ptr, size_t len);

#ifdef __cplusplus
}
#endif

#endif
