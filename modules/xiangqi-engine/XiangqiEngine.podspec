Pod::Spec.new do |s|
  s.name = 'XiangqiEngine'
  s.version = '1.0.0'
  s.summary = 'Offline Xiangqi search and endgame solver'
  s.homepage = 'https://localhost/xiangqi-engine'
  s.license = 'MIT'
  s.author = 'Xiangqi'
  s.source = { :path => '.' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = 'ios/*.{h,mm,swift}', 'src/*.{hpp,cpp}'
  s.public_header_files = 'ios/XQEngineBridge.h'
  s.libraries = 'c++'
  config = { 'DEFINES_MODULE' => 'YES', 'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17', 'GCC_ENABLE_CPP_EXCEPTIONS' => 'YES' }
  model_version = ENV['XQ_EXPERIMENTAL_NNUE']
  if %w[1 2].include?(model_version)
    s.resources = "models/xiangqi-v#{model_version}.nnue"
    config['GCC_PREPROCESSOR_DEFINITIONS'] = "$(inherited) XQ_BUNDLED_NNUE=#{model_version}"
  end
  s.pod_target_xcconfig = config
end
