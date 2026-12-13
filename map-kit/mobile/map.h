#include <stdint.h>
int64_t map_tile(double lat, double lon, int32_t zoom);
double map_project(double lat, double lon, double a_lat, double a_lon, double b_lat, double b_lon);
