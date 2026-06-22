Pod::Spec.new do |s|
  s.name = 'NexoraLan'
  s.version = '0.1.0'
  s.summary = 'Capacitor plugin for local-first UDP device discovery and control (nexora-lan/1 protocol)'
  s.license = 'MIT'
  s.homepage = 'https://github.com/nexora/nexora-lan'
  s.author = 'Nexora'
  s.source = { :git => 'https://github.com/nexora/nexora-lan.git', :tag => s.version.to_s }
  s.source_files = 'ios/Plugin/**/*.{swift,h,m}'
  s.ios.deployment_target  = '14.0'
  s.dependency 'Capacitor'
  s.swift_version = '5.1'
end
