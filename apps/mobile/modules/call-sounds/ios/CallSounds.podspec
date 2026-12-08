Pod::Spec.new do |s|
  s.name           = 'CallSounds'
  s.version        = '0.1.0'
  s.summary        = 'Plays short sounds inside the audio session a call already holds.'
  s.author         = 'Sisoda'
  s.homepage       = 'https://github.com/reloading01/sisoda'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '15.1' }
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'livekit-react-native'
  s.source_files = '**/*.{swift,h}'
  s.vendored_frameworks = 'SisodaDfn3.xcframework'
end
