#pragma once

#include <stdint.h>

#define SISODA_DFN3_FRAME 480
#define SISODA_DFN3_OK 0
// Processed, but the last second of frames took more than 6 ms each on average.
#define SISODA_DFN3_OVERLOADED 1
#define SISODA_DFN3_FAILED 2

typedef struct Dfn3 Dfn3;

// Slow (loads the model); returns NULL if it fails.
Dfn3 *sisoda_dfn3_create(void);
// One 10 ms mono frame at 48 kHz, floats in the int16 range, denoised in place.
int32_t sisoda_dfn3_process(Dfn3 *state, float *samples);
void sisoda_dfn3_free(Dfn3 *state);
