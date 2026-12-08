import AVFoundation
import ExpoModulesCore

// AVAudioPlayer plays within whatever AVAudioSession is active and never changes its category or
// activation, so a LiveKit call keeps its microphone and speaker while a sound plays.
public class CallSoundsModule: Module {
  private var players: [String: AVAudioPlayer] = [:]

  public func definition() -> ModuleDefinition {
    Name("SisodaCallSounds")
    Events("onDenoiseOverload")

    OnCreate {
      MicGate.install()
      MicGate.shared.onDenoiseOverload = { [weak self] in self?.sendEvent("onDenoiseOverload") }
    }

    Function("setMicGate") { (open: Bool) in
      MicGate.shared.setOpen(open)
    }

    // Sis Perdesi: DeepFilterNet3 on the sent audio.
    Function("setDenoise") { (on: Bool) in
      MicGate.shared.setDenoise(on)
    }

    AsyncFunction("play") { (uri: String, volume: Double) in
      guard let url = URL(string: uri), url.isFileURL else {
        throw Exception(name: "BadSoundUri", description: "Not a local file: \(uri)")
      }
      let player = try self.players[uri] ?? AVAudioPlayer(contentsOf: url)
      self.players[uri] = player
      player.volume = Float(volume)
      player.currentTime = 0
      player.play()
    }.runOnQueue(.main)

    AsyncFunction("release") {
      self.players.values.forEach { $0.stop() }
      self.players.removeAll()
    }.runOnQueue(.main)
  }
}
