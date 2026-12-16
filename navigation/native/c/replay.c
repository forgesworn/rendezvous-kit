/*
 * Replays navigation/native/vectors.tsv through the C interface and compares
 * every output with what the WebAssembly core produced. Text, structure and
 * every character inside strings must match exactly, and so must whole
 * numbers such as times. Fractional numbers may differ by one part in 10^9:
 * native builds use the platform's maths library, which can round the last
 * digit differently. This is the only place that tolerance lives.
 *
 *   replay vectors.tsv [native.tsv]
 *
 * With a second path, writes the vectors with this platform's own outputs,
 * which the JNI and Swift bindings then match byte for byte.
 *
 * Exits 0 when every call agrees, 1 on any difference, 2 on a damaged file.
 */
#include <math.h>
#include "../nav.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_FIELDS 8
#define MAX_HANDLES 16

typedef struct {
  const char *text;
  size_t len;
} Field;

/* A named handle and its kind: 'p' plan, 'r' trip, 'g' guide, 't' towns, 'd' directory. */
typedef struct {
  char name[32];
  char kind;
  void *ptr;
} Handle;

static Handle handles[MAX_HANDLES];
static long failures = 0, checked = 0, exact = 0, line_number = 0;
static FILE *out = NULL;

static const uint8_t *bytes(Field f) { return (const uint8_t *)f.text; }

static void *find(Field name, char kind) {
  for (int i = 0; i < MAX_HANDLES; i++)
    if (handles[i].ptr && strlen(handles[i].name) == name.len && !memcmp(handles[i].name, name.text, name.len)) {
      if (handles[i].kind == kind) return handles[i].ptr;
      break;
    }
  fprintf(stderr, "line %ld: no %c handle named %.*s\n", line_number, kind, (int)name.len, name.text);
  exit(2);
}

static void keep(Field name, char kind, void *ptr) {
  for (int i = 0; i < MAX_HANDLES; i++)
    if (!handles[i].ptr) {
      if (name.len >= sizeof handles[i].name) break;
      memcpy(handles[i].name, name.text, name.len);
      handles[i].name[name.len] = 0;
      handles[i].kind = kind;
      handles[i].ptr = ptr;
      return;
    }
  fprintf(stderr, "line %ld: too many handles\n", line_number);
  exit(2);
}

static void drop(Field name) {
  for (int i = 0; i < MAX_HANDLES; i++)
    if (handles[i].ptr && strlen(handles[i].name) == name.len && !memcmp(handles[i].name, name.text, name.len)) {
      handles[i].ptr = NULL;
      return;
    }
}

typedef struct {
  uint8_t *ptr;
  size_t len;
} Bytes;

/* Binary arguments travel as lower-case hex. */
static Bytes unhex(Field f) {
  Bytes b = {malloc(f.len / 2 + 1), f.len / 2};
  if (!b.ptr || f.len % 2) exit(2);
  for (size_t i = 0; i < b.len; i++) {
    unsigned v;
    if (sscanf(f.text + 2 * i, "%2x", &v) != 1) exit(2);
    b.ptr[i] = (uint8_t)v;
  }
  return b;
}

static double number(Field f) {
  char buf[64];
  if (f.len >= sizeof buf) exit(2);
  memcpy(buf, f.text, f.len);
  buf[f.len] = 0;
  char *end;
  double value = strtod(buf, &end);
  if (*end) {
    fprintf(stderr, "line %ld: not a number: %s\n", line_number, buf);
    exit(2);
  }
  return value;
}

static int digit(char c) { return c >= '0' && c <= '9'; }

/* Length of the JSON number at s, or 0. */
static size_t number_at(const char *s, size_t n) {
  size_t i = 0;
  if (i < n && s[i] == '-') i++;
  if (i >= n || !digit(s[i])) return 0;
  while (i < n && (digit(s[i]) || s[i] == '.' || s[i] == 'e' || s[i] == 'E' || ((s[i] == '+' || s[i] == '-') && (s[i - 1] == 'e' || s[i - 1] == 'E')))) i++;
  return i;
}

/* Whether a number token has a fraction or an exponent. */
static int fractional(const char *s, size_t n) {
  for (size_t i = 0; i < n; i++)
    if (s[i] == '.' || s[i] == 'e' || s[i] == 'E') return 1;
  return 0;
}

/* The value of a whole token, or NAN if any of it is not part of the number. */
static double token(const char *s, size_t n) {
  char buf[64], *end;
  if (n >= sizeof buf) return NAN;
  memcpy(buf, s, n);
  buf[n] = 0;
  double value = strtod(buf, &end);
  return end == buf + n ? value : NAN;
}

/* Equal outside numbers. Whole numbers match exactly; others within one part in 10^9. */
static int similar(const char *a, size_t an, const char *b, size_t bn) {
  size_t i = 0, j = 0;
  int quoted = 0;
  while (i < an && j < bn) {
    if (!quoted) {
      size_t x = number_at(a + i, an - i), y = number_at(b + j, bn - j);
      if (x && y) {
        if (!fractional(a + i, x) && !fractional(b + j, y)) {
          if (x != y || memcmp(a + i, b + j, x)) return 0;
        } else {
          double u = token(a + i, x), v = token(b + j, y);
          double scale = fmax(1.0, fmax(fabs(u), fabs(v)));
          if (!(fabs(u - v) <= 1e-9 * scale)) return 0;
        }
        i += x, j += y;
        continue;
      }
    }
    if (a[i] != b[j]) return 0;
    if (a[i] == '\\' && quoted) {
      if (i + 1 >= an || j + 1 >= bn || a[i + 1] != b[j + 1]) return 0;
      i += 2, j += 2;
      continue;
    }
    if (a[i] == '"') quoted = !quoted;
    i++, j++;
  }
  return i == an && j == bn;
}

static void expect(const char *what, const uint8_t *got, size_t got_len, Field want) {
  checked++;
  if (out) {
    fputc('\t', out);
    fwrite(got, 1, got_len, out);
  }
  if (got_len == want.len && !memcmp(got, want.text, want.len)) {
    exact++;
    return;
  }
  if (similar((const char *)got, got_len, want.text, want.len)) return;
  if (failures++ < 5) {
    size_t at = 0;
    while (at < got_len && at < want.len && got[at] == (uint8_t)want.text[at]) at++;
    size_t from = at > 40 ? at - 40 : 0;
    fprintf(stderr, "line %ld %s differs at byte %zu\n  got:  %.*s\n  want: %.*s\n", line_number, what, at,
            (int)((got_len - from) < 120 ? got_len - from : 120), got + from, (int)((want.len - from) < 120 ? want.len - from : 120),
            want.text + from);
  }
}

static void output(const char *what, NavBuffer *buf, Field want) {
  if (!buf) {
    fprintf(stderr, "line %ld: %s returned no buffer\n", line_number, what);
    exit(2);
  }
  expect(what, buf->ptr, buf->len, want);
  nav_buffer_free(buf);
}

/* A constructor gives a handle, or NULL with the reason in nav_error. */
static void made(const char *what, Field name, char kind, void *ptr, Field want) {
  if (ptr) {
    keep(name, kind, ptr);
    expect(what, (const uint8_t *)"ok", 2, want);
  } else {
    output(what, nav_error(), want);
  }
}

#define IS(op) (f[0].len == strlen(op) && !memcmp(f[0].text, op, f[0].len))

int main(int argc, char **argv) {
  if (argc != 2 && argc != 3) {
    fprintf(stderr, "usage: replay vectors.tsv [native.tsv]\n");
    return 2;
  }
  if (argc == 3 && !(out = fopen(argv[2], "wb"))) return 2;
  FILE *file = fopen(argv[1], "rb");
  if (!file) return 2;
  fseek(file, 0, SEEK_END);
  long size = ftell(file);
  rewind(file);
  char *data = malloc((size_t)size + 1);
  if (!data || fread(data, 1, (size_t)size, file) != (size_t)size) return 2;
  fclose(file);
  data[size] = 0;
  if (strlen(data) != (size_t)size) {
    fprintf(stderr, "%s holds a NUL byte\n", argv[1]);
    return 2;
  }

  for (char *line = data; *line; ) {
    char *end = strchr(line, '\n');
    if (!end) end = line + strlen(line);
    line_number++;
    Field f[MAX_FIELDS];
    int n = 0;
    for (char *p = line; ; ) {
      char *tab = memchr(p, '\t', (size_t)(end - p));
      if (n == MAX_FIELDS) return 2;
      f[n].text = p;
      f[n].len = (size_t)((tab ? tab : end) - p);
      n++;
      if (!tab) break;
      p = tab + 1;
    }
    /* Copy every field but the expected output; expect() writes this platform's. */
    int calls = !(IS("plan_free") || IS("trip_free") || IS("guide_reset") || IS("guide_free") || IS("towns_free") || IS("directory_free"));
    if (out)
      for (int k = 0; k < n - calls; k++) {
        if (k) fputc('\t', out);
        fwrite(f[k].text, 1, f[k].len, out);
      }
    if (IS("route_request") && n == 3) output("route_request", nav_route_request(bytes(f[1]), f[1].len), f[2]);
    else if (IS("plan_new") && n == 5) made("plan_new", f[1], 'p', nav_plan_new(bytes(f[2]), f[2].len, bytes(f[3]), f[3].len), f[4]);
    else if (IS("plan_summary") && n == 3) output("plan_summary", nav_plan_summary(find(f[1], 'p')), f[2]);
    else if (IS("plan_traffic") && n == 6)
      output("plan_traffic", nav_plan_traffic(find(f[1], 'p'), bytes(f[2]), f[2].len, number(f[3]), (uint32_t)number(f[4])), f[5]);
    else if (IS("plan_journey") && n == 5)
      output("plan_journey", nav_plan_journey(find(f[1], 'p'), (uint32_t)number(f[2]), bytes(f[3]), f[3].len), f[4]);
    else if (IS("plan_walk_request") && n == 5)
      output("plan_walk_request", nav_plan_walk_request(find(f[1], 'p'), (uint32_t)number(f[2]), (uint32_t)number(f[3])), f[4]);
    else if (IS("plan_walk") && n == 6)
      output("plan_walk", nav_plan_walk(find(f[1], 'p'), (uint32_t)number(f[2]), (uint32_t)number(f[3]), bytes(f[4]), f[4].len), f[5]);
    else if (IS("plan_free") && n == 2) nav_plan_free(find(f[1], 'p')), drop(f[1]);
    else if (IS("trip_new") && n == 3) made("trip_new", f[1], 'r', nav_trip_new(), f[2]);
    else if (IS("trip_set") && n == 6)
      output("trip_set", nav_trip_set(find(f[1], 'r'), (uint32_t)number(f[2]), find(f[3], 'p'), (uint32_t)number(f[4])), f[5]);
    else if (IS("trip_summary") && n == 4) output("trip_summary", nav_trip_summary(find(f[1], 'r'), bytes(f[2]), f[2].len), f[3]);
    else if (IS("trip_record") && n == 6)
      output("trip_record", nav_trip_record(find(f[1], 'r'), bytes(f[2]), f[2].len, bytes(f[3]), f[3].len, (uint32_t)number(f[4])), f[5]);
    else if (IS("trip_saved_summary") && n == 3) output("trip_saved_summary", nav_trip_saved_summary(bytes(f[1]), f[1].len), f[2]);
    else if (IS("trip_free") && n == 2) nav_trip_free(find(f[1], 'r')), drop(f[1]);
    else if (IS("guide_new") && n == 4) made("guide_new", f[1], 'g', nav_guide_new(bytes(f[2]), f[2].len), f[3]);
    else if (IS("guide_open") && n == 5) made("guide_open", f[1], 'g', nav_guide_open(bytes(f[2]), f[2].len, (uint32_t)number(f[3])), f[4]);
    else if (IS("guide_open_part") && n == 6)
      made("guide_open_part", f[1], 'g', nav_guide_open_part(bytes(f[2]), f[2].len, (uint32_t)number(f[3]), (uint32_t)number(f[4])), f[5]);
    else if (IS("guide_info") && n == 3) output("guide_info", nav_guide_info(find(f[1], 'g')), f[2]);
    else if (IS("guide_reroute") && n == 5)
      output("guide_reroute", nav_guide_reroute(find(f[1], 'g'), number(f[2]), number(f[3])), f[4]);
    else if (IS("guide_replace") && n == 5)
      output("guide_replace", nav_guide_replace(find(f[1], 'g'), bytes(f[2]), f[2].len, bytes(f[3]), f[3].len), f[4]);
    else if (IS("guide_fix") && n == 7)
      output("guide_fix", nav_guide_fix(find(f[1], 'g'), number(f[2]), number(f[3]), number(f[4]), number(f[5])), f[6]);
    else if (IS("guide_reset") && n == 2) nav_guide_reset(find(f[1], 'g'));
    else if (IS("guide_free") && n == 2) nav_guide_free(find(f[1], 'g')), drop(f[1]);
    else if (IS("towns_new") && n == 4) made("towns_new", f[1], 't', nav_towns_new(bytes(f[2]), f[2].len), f[3]);
    else if (IS("towns_search") && n == 4) output("towns_search", nav_towns_search(find(f[1], 't'), bytes(f[2]), f[2].len), f[3]);
    else if (IS("towns_free") && n == 2) nav_towns_free(find(f[1], 't')), drop(f[1]);
    else if (IS("directory_new") && n == 7) {
      Bytes streets = unhex(f[4]);
      made("directory_new", f[1], 'd', nav_directory_new(bytes(f[2]), f[2].len, bytes(f[3]), f[3].len, streets.ptr, streets.len, f[5].len == 1 && f[5].text[0] == '1'), f[6]);
      free(streets.ptr);
    } else if (IS("directory_search") && n == 4)
      output("directory_search", nav_directory_search(find(f[1], 'd'), bytes(f[2]), f[2].len), f[3]);
    else if (IS("directory_free") && n == 2) nav_directory_free(find(f[1], 'd')), drop(f[1]);
    else if (IS("postcode_area") && n == 3) output("postcode_area", nav_postcode_area(bytes(f[1]), f[1].len), f[2]);
    else if (IS("map_corridor") && n == 3) output("map_corridor", nav_map_corridor(bytes(f[1]), f[1].len), f[2]);
    else if (IS("map_follow") && n == 3) output("map_follow", nav_map_follow(bytes(f[1]), f[1].len), f[2]);
    else if (IS("pairing") && n == 4) output("pairing", nav_pairing(bytes(f[2]), f[2].len, f[1].len == 1 && f[1].text[0] == '1'), f[3]);
    else if (IS("postcode_match") && n == 4) output("postcode_match", nav_postcode_match(bytes(f[1]), f[1].len, bytes(f[2]), f[2].len), f[3]);
    else {
      fprintf(stderr, "line %ld: unknown operation %.*s with %d fields\n", line_number, (int)f[0].len, f[0].text, n);
      return 2;
    }
    if (out) fputc('\n', out);
    line = *end ? end + 1 : end;
  }
  if (out && fclose(out)) return 2;
  for (int i = 0; i < MAX_HANDLES; i++)
    if (handles[i].ptr) {
      fprintf(stderr, "handle %s was never freed\n", handles[i].name);
      return 2;
    }
  free(data);
  printf("C: %ld of %ld outputs agree with the WebAssembly core over %ld calls, %ld byte for byte\n", checked - failures, checked, line_number, exact);
  return failures ? 1 : 0;
}
