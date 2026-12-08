// Pushes a raw mono 48 kHz float32 file ([-1, 1]) through sisoda_dfn3_process frame by frame, the way
// the capture post-processors do, and prints per-frame timings.
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

#include "sisoda_dfn3.h"

static double now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}

static int by_value(const void *a, const void *b) {
  double x = *(const double *)a, y = *(const double *)b;
  return (x > y) - (x < y);
}

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "usage: %s in.f32 out.f32\n", argv[0]);
    return 2;
  }
  FILE *in = fopen(argv[1], "rb");
  FILE *out = fopen(argv[2], "wb");
  if (!in || !out) {
    perror("open");
    return 1;
  }
  double started = now_ms();
  Dfn3 *state = sisoda_dfn3_create();
  if (!state) return 1;
  printf("create_ms %.1f\n", now_ms() - started);

  size_t capacity = 1 << 16, count = 0, overloads = 0;
  double *times = malloc(capacity * sizeof *times);
  float frame[SISODA_DFN3_FRAME];
  while (fread(frame, sizeof(float), SISODA_DFN3_FRAME, in) == SISODA_DFN3_FRAME) {
    for (int i = 0; i < SISODA_DFN3_FRAME; i++) frame[i] *= 32768.f;
    double t0 = now_ms();
    int32_t status = sisoda_dfn3_process(state, frame);
    double spent = now_ms() - t0;
    if (status == SISODA_DFN3_FAILED) return 1;
    if (status == SISODA_DFN3_OVERLOADED) overloads++;
    for (int i = 0; i < SISODA_DFN3_FRAME; i++) frame[i] /= 32768.f;
    fwrite(frame, sizeof(float), SISODA_DFN3_FRAME, out);
    if (count == capacity) times = realloc(times, (capacity *= 2) * sizeof *times);
    times[count++] = spent;
  }
  sisoda_dfn3_free(state);
  fclose(in);
  fclose(out);

  double sum = 0;
  for (size_t i = 0; i < count; i++) sum += times[i];
  qsort(times, count, sizeof *times, by_value);
  printf("frames %zu mean_ms %.3f p50_ms %.3f p99_ms %.3f p999_ms %.3f max_ms %.3f overloads %zu\n", count, sum / count,
         times[count / 2], times[count * 99 / 100], times[count * 999 / 1000], times[count - 1], overloads);
  return 0;
}
