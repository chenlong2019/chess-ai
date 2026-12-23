Pod::Spec.new do |s|
  s.name = 'JieqiEngine'
  s.version = '2.2.0'
  s.summary = 'Local hidden-piece Chinese chess search'
  s.homepage = 'https://localhost/jieqi-engine'
  s.license = 'MIT'
  s.author = 'Jieqi'
  s.source = { :path => '.' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = 'apple/*.{h,hpp,mm,swift,cpp}', 'cpp/*.{hpp,cpp}'
  s.public_header_files = 'apple/JQEngineBridge.h'
  s.libraries = 'c++'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17',
    'HEADER_SEARCH_PATHS' => '$(inherited) "$(PODS_TARGET_SRCROOT)/cpp" "$(PODS_TARGET_SRCROOT)/../jieqiv2-engine/include"',
    'GCC_ENABLE_CPP_EXCEPTIONS' => 'YES',
    'GCC_OPTIMIZATION_LEVEL' => '3'
  }
end
