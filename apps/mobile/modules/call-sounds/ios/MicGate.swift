import Foundation
import LiveKitWebRTC
import livekit_react_native

// Stands in front of LiveKit's capture post-processor, which also feeds the microphone level meter, and
// zeroes the sent audio after it while the voice gate is shut, so the meter keeps hearing. In between,
// Sis Perdesi (DeepFilterNet3) denoises what is sent.
final class MicGate: NSObject, LKRTCAudioCustomProcessingDelegate {
  static let shared = MicGate()

  private let inner = LKAudioProcessingManager.sharedInstance().capturePostProcessingAdapter
  private let lock = NSLock()
  private var isOpen = true

  var onDenoiseOverload: (() -> Void)?
  // Loading and freeing the model take long, so they run here and never on the capture thread.
  private let loader = DispatchQueue(label: "app.sisoda.dfn3")
  // Guards `dfn3` and `sampleRate`; the capture thread holds it while denoising a frame.
  private let dfn3Lock = NSLock()
  private var dfn3: OpaquePointer?
  private var sampleRate = 0

  // The module holds the delegate weakly; `shared` keeps it alive.
  static func install() {
    LKAudioProcessingManager.sharedInstance().audioProcessingModule.capturePostProcessingDelegate = shared
  }

  func setOpen(_ open: Bool) {
    lock.lock()
    isOpen = open
    lock.unlock()
  }

  func setDenoise(_ on: Bool) {
    loader.async {
      self.dfn3Lock.lock()
      let current = self.dfn3
      if !on { self.dfn3 = nil }
      self.dfn3Lock.unlock()
      if !on {
        if let current { sisoda_dfn3_free(current) }
        return
      }
      guard current == nil else { return }
      guard let created = sisoda_dfn3_create() else {
        NSLog("SisodaMicGate: loading DeepFilterNet3 failed")
        return
      }
      self.dfn3Lock.lock()
      self.dfn3 = created
      self.dfn3Lock.unlock()
    }
  }

  func audioProcessingInitialize(sampleRate sampleRateHz: Int, channels: Int) {
    inner.audioProcessingInitialize(sampleRate: sampleRateHz, channels: channels)
    dfn3Lock.lock()
    sampleRate = sampleRateHz
    dfn3Lock.unlock()
    if sampleRateHz != 48000 { NSLog("SisodaMicGate: capture runs at %d Hz; Sis Perdesi needs 48000 and stays off", sampleRateHz) }
  }

  func audioProcessingProcess(audioBuffer: LKRTCAudioBuffer) {
    inner.audioProcessingProcess(audioBuffer: audioBuffer)
    denoise(audioBuffer)
    lock.lock()
    let open = isOpen
    lock.unlock()
    if open { return }
    for channel in 0..<audioBuffer.channels {
      audioBuffer.rawBuffer(forChannel: channel).update(repeating: 0, count: audioBuffer.frames)
    }
  }

  private func denoise(_ audioBuffer: LKRTCAudioBuffer) {
    dfn3Lock.lock()
    defer { dfn3Lock.unlock() }
    guard let dfn3, sampleRate == 48000, audioBuffer.channels == 1, audioBuffer.frames == Int(SISODA_DFN3_FRAME) else { return }
    let status = sisoda_dfn3_process(dfn3, audioBuffer.rawBuffer(forChannel: 0))
    if status == SISODA_DFN3_OK { return }
    NSLog("SisodaMicGate: %@", status == SISODA_DFN3_OVERLOADED ? "DeepFilterNet3 is too slow on this device" : "DeepFilterNet3 failed on a frame")
    self.dfn3 = nil
    loader.async {
      sisoda_dfn3_free(dfn3)
      if status == SISODA_DFN3_OVERLOADED { self.onDenoiseOverload?() }
    }
  }

  func audioProcessingRelease() {
    inner.audioProcessingRelease()
  }
}
