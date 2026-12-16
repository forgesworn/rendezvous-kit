/*
 * JNI bridge from dev.forgesworn.navigation.NavCore to the C interface in
 * nav.h. It only copies bytes: every input arrives as a byte[] of UTF-8 and
 * every output leaves as one, so text outside the Basic Multilingual Plane
 * survives (JNI's own string calls use modified UTF-8 and would not).
 *
 * A constructor that fails reads nav_error in the same native call, on the
 * same thread, and throws IllegalArgumentException with that JSON. The core's
 * error messages are fixed ASCII text.
 */
#include <jni.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "../nav.h"

#define FN(name) Java_dev_forgesworn_navigation_NavCore_##name

typedef struct {
  jbyteArray array;
  jbyte *ptr;
  jsize len;
} Borrowed;

/* Borrow a byte[]'s contents. An empty array passes NULL, which the core
 * reads as empty. On failure an exception is pending, so stop calling JNI. */
static int borrow(JNIEnv *env, jbyteArray array, Borrowed *b) {
  b->array = array;
  b->ptr = NULL;
  b->len = (*env)->GetArrayLength(env, array);
  if (!b->len) return 1;
  b->ptr = (*env)->GetByteArrayElements(env, array, NULL);
  return b->ptr != NULL;
}

static void give_back(JNIEnv *env, Borrowed *b) {
  if (b->ptr) (*env)->ReleaseByteArrayElements(env, b->array, b->ptr, JNI_ABORT);
}

#define IN(b) (const uint8_t *)(b).ptr, (size_t)(b).len

static void throw_named(JNIEnv *env, const char *type, const char *message) {
  jclass cls = (*env)->FindClass(env, type);
  if (cls) (*env)->ThrowNew(env, cls, message);
}

static jbyteArray take(JNIEnv *env, NavBuffer *buf) {
  if (!buf) {
    throw_named(env, "java/lang/OutOfMemoryError", "The navigation core returned no buffer");
    return NULL;
  }
  if (buf->len > INT32_MAX) {
    nav_buffer_free(buf);
    throw_named(env, "java/lang/OutOfMemoryError", "The navigation core returned more than a byte[] holds");
    return NULL;
  }
  jbyteArray out = (*env)->NewByteArray(env, (jsize)buf->len);
  if (out) (*env)->SetByteArrayRegion(env, out, 0, (jsize)buf->len, (const jbyte *)buf->ptr);
  nav_buffer_free(buf);
  return out;
}

static jlong made(JNIEnv *env, void *handle) {
  if (handle) return (jlong)(intptr_t)handle;
  NavBuffer *buf = nav_error();
  char *message = buf ? malloc(buf->len + 1) : NULL;
  if (message) {
    memcpy(message, buf->ptr, buf->len);
    message[buf->len] = 0;
  }
  if (buf) nav_buffer_free(buf);
  throw_named(env, "java/lang/IllegalArgumentException", message ? message : "{\"error\":\"Unknown\"}");
  free(message);
  return 0;
}

#define HANDLE(type, h) ((type *)(intptr_t)(h))

JNIEXPORT jbyteArray JNICALL FN(nRouteRequest)(JNIEnv *env, jclass cls, jbyteArray input) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, input, &a) ? take(env, nav_route_request(IN(a))) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT jlong JNICALL FN(nPlanNew)(JNIEnv *env, jclass cls, jbyteArray request, jbyteArray response) {
  (void)cls;
  Borrowed a = {0}, b = {0};
  int ok = borrow(env, request, &a) && borrow(env, response, &b);
  jlong out = ok ? made(env, nav_plan_new(IN(a), IN(b))) : 0;
  give_back(env, &a);
  give_back(env, &b);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nPlanSummary)(JNIEnv *env, jclass cls, jlong plan) {
  (void)cls;
  return take(env, nav_plan_summary(HANDLE(NavPlan, plan)));
}

JNIEXPORT jbyteArray JNICALL FN(nPlanWalkRequest)(JNIEnv *env, jclass cls, jlong plan, jint index, jint stage) {
  (void)cls;
  return take(env, nav_plan_walk_request(HANDLE(NavPlan, plan), (uint32_t)index, (uint32_t)stage));
}

JNIEXPORT jbyteArray JNICALL FN(nPlanWalk)(JNIEnv *env, jclass cls, jlong plan, jint index, jint stage, jbyteArray response) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, response, &a) ? take(env, nav_plan_walk(HANDLE(NavPlan, plan), (uint32_t)index, (uint32_t)stage, IN(a))) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nPlanTraffic)(JNIEnv *env, jclass cls, jlong plan, jbyteArray snapshot, jdouble now, jint source) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, snapshot, &a) ? take(env, nav_plan_traffic(HANDLE(NavPlan, plan), IN(a), now, (uint32_t)source)) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nPlanJourney)(JNIEnv *env, jclass cls, jlong plan, jint index, jbyteArray name) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, name, &a) ? take(env, nav_plan_journey(HANDLE(NavPlan, plan), (uint32_t)index, IN(a))) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT void JNICALL FN(nPlanFree)(JNIEnv *env, jclass cls, jlong plan) {
  (void)env, (void)cls;
  nav_plan_free(HANDLE(NavPlan, plan));
}

JNIEXPORT jlong JNICALL FN(nTripNew)(JNIEnv *env, jclass cls) {
  (void)cls;
  return made(env, nav_trip_new());
}

JNIEXPORT jbyteArray JNICALL FN(nTripSet)(JNIEnv *env, jclass cls, jlong trip, jint leg, jlong plan, jint index) {
  (void)cls;
  return take(env, nav_trip_set(HANDLE(NavTrip, trip), (uint32_t)leg, HANDLE(NavPlan, plan), (uint32_t)index));
}

JNIEXPORT jbyteArray JNICALL FN(nTripSummary)(JNIEnv *env, jclass cls, jlong trip, jbyteArray stays) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, stays, &a) ? take(env, nav_trip_summary(HANDLE(NavTrip, trip), IN(a))) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nTripRecord)(JNIEnv *env, jclass cls, jlong trip, jbyteArray names, jbyteArray stays, jint index) {
  (void)cls;
  Borrowed a = {0}, b = {0};
  int ok = borrow(env, names, &a) && borrow(env, stays, &b);
  jbyteArray out = ok ? take(env, nav_trip_record(HANDLE(NavTrip, trip), IN(a), IN(b), (uint32_t)index)) : NULL;
  give_back(env, &a);
  give_back(env, &b);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nTripSavedSummary)(JNIEnv *env, jclass cls, jbyteArray record) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, record, &a) ? take(env, nav_trip_saved_summary(IN(a))) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT void JNICALL FN(nTripFree)(JNIEnv *env, jclass cls, jlong trip) {
  (void)env, (void)cls;
  nav_trip_free(HANDLE(NavTrip, trip));
}

JNIEXPORT jlong JNICALL FN(nGuideNew)(JNIEnv *env, jclass cls, jbyteArray journey) {
  (void)cls;
  Borrowed a = {0};
  jlong out = borrow(env, journey, &a) ? made(env, nav_guide_new(IN(a))) : 0;
  give_back(env, &a);
  return out;
}

JNIEXPORT jlong JNICALL FN(nGuideOpen)(JNIEnv *env, jclass cls, jbyteArray journey, jint stage) {
  (void)cls;
  Borrowed a = {0};
  jlong out = borrow(env, journey, &a) ? made(env, nav_guide_open(IN(a), (uint32_t)stage)) : 0;
  give_back(env, &a);
  return out;
}

JNIEXPORT jlong JNICALL FN(nGuideOpenPart)(JNIEnv *env, jclass cls, jbyteArray record, jint part, jint stage) {
  (void)cls;
  Borrowed a = {0};
  jlong out = borrow(env, record, &a) ? made(env, nav_guide_open_part(IN(a), (uint32_t)part, (uint32_t)stage)) : 0;
  give_back(env, &a);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nGuideInfo)(JNIEnv *env, jclass cls, jlong session) {
  (void)cls;
  return take(env, nav_guide_info(HANDLE(NavSession, session)));
}

JNIEXPORT jbyteArray JNICALL FN(nGuideReroute)(JNIEnv *env, jclass cls, jlong session, jdouble lat, jdouble lon) {
  (void)cls;
  return take(env, nav_guide_reroute(HANDLE(NavSession, session), lat, lon));
}

JNIEXPORT jbyteArray JNICALL FN(nGuideReplace)(JNIEnv *env, jclass cls, jlong session, jbyteArray request, jbyteArray response) {
  (void)cls;
  Borrowed a = {0}, b = {0};
  int ok = borrow(env, request, &a) && borrow(env, response, &b);
  jbyteArray out = ok ? take(env, nav_guide_replace(HANDLE(NavSession, session), IN(a), IN(b))) : NULL;
  give_back(env, &a);
  give_back(env, &b);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nGuideFix)(JNIEnv *env, jclass cls, jlong session, jdouble lat, jdouble lon, jdouble accuracy, jdouble time) {
  (void)cls;
  return take(env, nav_guide_fix(HANDLE(NavSession, session), lat, lon, accuracy, time));
}

JNIEXPORT void JNICALL FN(nGuideReset)(JNIEnv *env, jclass cls, jlong session) {
  (void)env, (void)cls;
  nav_guide_reset(HANDLE(NavSession, session));
}

JNIEXPORT void JNICALL FN(nGuideFree)(JNIEnv *env, jclass cls, jlong session) {
  (void)env, (void)cls;
  nav_guide_free(HANDLE(NavSession, session));
}

JNIEXPORT jlong JNICALL FN(nTownsNew)(JNIEnv *env, jclass cls, jbyteArray rows) {
  (void)cls;
  Borrowed a = {0};
  jlong out = borrow(env, rows, &a) ? made(env, nav_towns_new(IN(a))) : 0;
  give_back(env, &a);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nTownsSearch)(JNIEnv *env, jclass cls, jlong towns, jbyteArray query) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, query, &a) ? take(env, nav_towns_search(HANDLE(NavTowns, towns), IN(a))) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT void JNICALL FN(nTownsFree)(JNIEnv *env, jclass cls, jlong towns) {
  (void)env, (void)cls;
  nav_towns_free(HANDLE(NavTowns, towns));
}

JNIEXPORT jlong JNICALL FN(nDirectoryNew)(JNIEnv *env, jclass cls, jbyteArray towns, jbyteArray landmarks, jbyteArray streets, jboolean complete) {
  (void)cls;
  Borrowed a = {0}, b = {0}, c = {0};
  jlong out = borrow(env, towns, &a) && borrow(env, landmarks, &b) && borrow(env, streets, &c) ? made(env, nav_directory_new(IN(a), IN(b), IN(c), complete == JNI_TRUE)) : 0;
  give_back(env, &c);
  give_back(env, &b);
  give_back(env, &a);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nDirectorySearch)(JNIEnv *env, jclass cls, jlong directory, jbyteArray query) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, query, &a) ? take(env, nav_directory_search(HANDLE(NavDirectory, directory), IN(a))) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT void JNICALL FN(nDirectoryFree)(JNIEnv *env, jclass cls, jlong directory) {
  (void)env, (void)cls;
  nav_directory_free(HANDLE(NavDirectory, directory));
}

JNIEXPORT jbyteArray JNICALL FN(nMapCorridor)(JNIEnv *env, jclass cls, jbyteArray route) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, route, &a) ? take(env, nav_map_corridor(IN(a))) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nMapFollow)(JNIEnv *env, jclass cls, jbyteArray step) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, step, &a) ? take(env, nav_map_follow(IN(a))) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nPostcodeArea)(JNIEnv *env, jclass cls, jbyteArray query) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, query, &a) ? take(env, nav_postcode_area(IN(a))) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nPairing)(JNIEnv *env, jclass cls, jbyteArray text, jboolean loopback) {
  (void)cls;
  Borrowed a = {0};
  jbyteArray out = borrow(env, text, &a) ? take(env, nav_pairing(IN(a), loopback == JNI_TRUE)) : NULL;
  give_back(env, &a);
  return out;
}

JNIEXPORT jbyteArray JNICALL FN(nPostcodeMatch)(JNIEnv *env, jclass cls, jbyteArray pack, jbyteArray query) {
  (void)cls;
  Borrowed a = {0}, b = {0};
  int ok = borrow(env, pack, &a) && borrow(env, query, &b);
  jbyteArray out = ok ? take(env, nav_postcode_match(IN(a), IN(b))) : NULL;
  give_back(env, &a);
  give_back(env, &b);
  return out;
}
