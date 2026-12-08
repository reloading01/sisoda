#[cfg(not(target_arch = "wasm32"))]
use std::time::Instant;

use df::tract::{DfParams, DfTract, RuntimeParams};
use ndarray::{ArrayView2, ArrayViewMut2};

pub const FRAME: usize = 480;
// WebRTC's audio buffers hold floats in the int16 range; DeepFilterNet expects [-1, 1].
const SCALE: f32 = 32768.;
// Over a second of frames, more than 6 ms per 10 ms frame leaves too little room on the capture thread.
#[cfg(not(target_arch = "wasm32"))]
const WINDOW: u32 = 100;
#[cfg(not(target_arch = "wasm32"))]
const BUDGET_NS: u128 = 6_000_000 * WINDOW as u128;

pub const DFN3_OK: i32 = 0;
pub const DFN3_OVERLOADED: i32 = 1;
pub const DFN3_FAILED: i32 = 2;

pub struct Dfn3 {
    model: DfTract,
    input: [f32; FRAME],
    #[cfg(not(target_arch = "wasm32"))]
    spent_ns: u128,
    #[cfg(not(target_arch = "wasm32"))]
    frames: u32,
}

/// Loads the bundled DeepFilterNet3 model; slow (hundreds of ms), so never call it on an audio thread.
/// Returns null if the model fails to load.
#[no_mangle]
pub extern "C" fn sisoda_dfn3_create() -> *mut Dfn3 {
    // libDF's C API and CLI thresholds; the looser defaults skip stages on quiet speech and audibly degrade it.
    let params = RuntimeParams::default_with_ch(1).with_thresholds(-15., 35., 35.);
    match DfTract::new(DfParams::default(), &params) {
        Ok(model) => Box::into_raw(Box::new(Dfn3 {
            model,
            input: [0.; FRAME],
            #[cfg(not(target_arch = "wasm32"))]
            spent_ns: 0,
            #[cfg(not(target_arch = "wasm32"))]
            frames: 0,
        })),
        Err(err) => {
            eprintln!("sisoda_dfn3: loading DeepFilterNet3 failed: {err:#}");
            std::ptr::null_mut()
        }
    }
}

/// Denoises one 10 ms mono frame of 48 kHz audio in place. The output lags the input by 30 ms.
///
/// # Safety
/// `state` comes from `sisoda_dfn3_create`; `samples` points to `FRAME` floats in the int16 range.
#[no_mangle]
pub unsafe extern "C" fn sisoda_dfn3_process(state: *mut Dfn3, samples: *mut f32) -> i32 {
    let state = &mut *state;
    let samples = std::slice::from_raw_parts_mut(samples, FRAME);
    #[cfg(not(target_arch = "wasm32"))]
    let started = Instant::now();
    for (input, sample) in state.input.iter_mut().zip(samples.iter()) {
        *input = sample / SCALE;
    }
    let input = ArrayView2::from_shape((1, FRAME), &state.input[..]).unwrap();
    let output = ArrayViewMut2::from_shape((1, FRAME), &mut samples[..]).unwrap();
    if let Err(err) = state.model.process(input, output) {
        eprintln!("sisoda_dfn3: processing a frame failed: {err:#}");
        for (sample, input) in samples.iter_mut().zip(state.input.iter()) {
            *sample = input * SCALE;
        }
        return DFN3_FAILED;
    }
    for sample in samples.iter_mut() {
        *sample *= SCALE;
    }
    #[cfg(not(target_arch = "wasm32"))]
    if state.overloaded(started) {
        return DFN3_OVERLOADED;
    }
    DFN3_OK
}

// wasm32-unknown-unknown has no clock; there the web worklet drops the frames a slow worker can't keep up with.
#[cfg(not(target_arch = "wasm32"))]
impl Dfn3 {
    fn overloaded(&mut self, started: Instant) -> bool {
        self.spent_ns += started.elapsed().as_nanos();
        self.frames += 1;
        if self.frames < WINDOW {
            return false;
        }
        let overloaded = self.spent_ns > BUDGET_NS;
        self.spent_ns = 0;
        self.frames = 0;
        overloaded
    }
}

/// # Safety
/// `state` comes from `sisoda_dfn3_create` and is not used afterwards.
#[no_mangle]
pub unsafe extern "C" fn sisoda_dfn3_free(state: *mut Dfn3) {
    drop(Box::from_raw(state));
}

#[cfg(target_os = "android")]
mod jni {
    use jni_sys::{jint, jlong, jobject, JNIEnv};

    use super::*;

    #[no_mangle]
    pub extern "system" fn Java_app_sisoda_callservice_Dfn3_create(_env: *mut JNIEnv, _this: jobject) -> jlong {
        sisoda_dfn3_create() as jlong
    }

    /// `buffer` is the direct ByteBuffer WebRTC hands the capture post-processor.
    #[no_mangle]
    pub unsafe extern "system" fn Java_app_sisoda_callservice_Dfn3_process(
        env: *mut JNIEnv,
        _this: jobject,
        state: jlong,
        buffer: jobject,
    ) -> jint {
        let samples = ((**env).GetDirectBufferAddress.unwrap())(env, buffer) as *mut f32;
        let capacity = ((**env).GetDirectBufferCapacity.unwrap())(env, buffer);
        if samples.is_null() || capacity < (FRAME * 4) as i64 {
            return DFN3_FAILED;
        }
        sisoda_dfn3_process(state as *mut Dfn3, samples)
    }

    #[no_mangle]
    pub unsafe extern "system" fn Java_app_sisoda_callservice_Dfn3_free(_env: *mut JNIEnv, _this: jobject, state: jlong) {
        sisoda_dfn3_free(state as *mut Dfn3)
    }
}

// The web worker writes each frame into this module's memory, so it needs a buffer to point at.
#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::FRAME;

    // One model per worker, so one frame buffer is enough.
    static mut BUFFER: [f32; FRAME] = [0.; FRAME];

    // DeepFilterNet3's inference draws no random numbers; a call would mean a bug, so it fails.
    fn no_randomness(_: &mut [u8]) -> Result<(), getrandom::Error> {
        Err(getrandom::Error::UNSUPPORTED)
    }
    getrandom::register_custom_getrandom!(no_randomness);

    #[no_mangle]
    pub extern "C" fn sisoda_dfn3_frame_length() -> usize {
        FRAME
    }

    #[no_mangle]
    pub extern "C" fn sisoda_dfn3_buffer() -> *mut f32 {
        std::ptr::addr_of_mut!(BUFFER).cast()
    }
}
