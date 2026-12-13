#include <stdint.h>
int64_t map_tile(double lat, double lon, int32_t zoom);
double map_project(double lat, double lon, double a_lat, double a_lon, double b_lat, double b_lon);
double map_label_fraction(double x1, double y1, double x2, double y2, double viewWidth,
                          double viewHeight, double width, double height);
int32_t map_labels_overlap(double x1, double y1, double w1, double h1, double angle1,
                           double x2, double y2, double w2, double h2, double angle2);
