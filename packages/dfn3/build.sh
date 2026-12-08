#!/bin/sh
# Rebuilds the DeepFilterNet3 libraries the call modules ship, from the pinned sources in Cargo.toml/Cargo.lock:
#   Android: ../../apps/mobile/modules/call-service/android/src/main/jniLibs/arm64-v8a/libsisoda_dfn3.so
#   iOS:     ../../apps/mobile/modules/call-sounds/ios/SisodaDfn3.xcframework (device arm64 + simulator arm64); its C header is
#            ../../apps/mobile/modules/call-sounds/ios/sisoda_dfn3.h, which the CallSounds pod exposes to Swift.
#   Web:     ../../apps/web/src/voice/sisoda_dfn3.wasm (wasm32 with SIMD, no imports), loaded by denoiseWorker.ts.
# Needs rustup (the toolchain in rust-toolchain.toml installs itself), Xcode and NDK 27.1.12297006.
set -eu
cd "$(dirname "$0")"

ndk="${ANDROID_NDK_HOME:-$HOME/Library/Android/sdk/ndk/27.1.12297006}"
llvm="$ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin"
export CC_aarch64_linux_android="$llvm/aarch64-linux-android24-clang"
export AR_aarch64_linux_android="$llvm/llvm-ar"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$CC_aarch64_linux_android"
# 16 KB pages, which Android 15+ devices may use and Google Play requires.
export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384"
export IPHONEOS_DEPLOYMENT_TARGET=15.1
# Every browser Sisoda supports runs WebAssembly SIMD.
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-C target-feature=+simd128"

cargo build --locked --release --target aarch64-linux-android
cargo build --locked --release --target aarch64-apple-ios
cargo build --locked --release --target aarch64-apple-ios-sim
cargo build --locked --release --target wasm32-unknown-unknown

jni=../../apps/mobile/modules/call-service/android/src/main/jniLibs/arm64-v8a
mkdir -p "$jni"
cp target/aarch64-linux-android/release/libsisoda_dfn3.so "$jni/"

xcframework=../../apps/mobile/modules/call-sounds/ios/SisodaDfn3.xcframework
rm -rf "$xcframework"
xcodebuild -create-xcframework \
  -library target/aarch64-apple-ios/release/libsisoda_dfn3.a \
  -library target/aarch64-apple-ios-sim/release/libsisoda_dfn3.a \
  -output "$xcframework"

cp target/wasm32-unknown-unknown/release/sisoda_dfn3.wasm ../../apps/web/src/voice/
