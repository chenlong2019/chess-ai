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
  # Vendored Pikafish sources (GPLv3, see pikafish/Copying.txt) are compiled
  # into this framework for internal, offline use only. main.cpp and the
  # universal-binary entries are intentionally not part of the copy.
  s.source_files = 'ios/*.{h,mm,swift}', 'src/*.{hpp,cpp}',
                   'pikafish/*.{h,cpp}', 'pikafish/nnue/*.{h,cpp}',
                   'pikafish/nnue/**/*.{h,cpp}',
                   'pikafish/external/**/*.{h,cpp}'
  s.public_header_files = 'ios/XQEngineBridge.h', 'ios/XQPikafishBridge.h'
  s.libraries = 'c++'
  # Search is integer/SIMD bound; Xcode's default -Os leaves measurable
  # throughput on the table. -flto must appear at both compile and link time:
  # compilation emits LLVM bitcode, the linker performs cross-TU inlining.
  config = {
    'DEFINES_MODULE' => 'YES',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17',
    'GCC_ENABLE_CPP_EXCEPTIONS' => 'YES',
    'GCC_OPTIMIZATION_LEVEL' => '3',
    'OTHER_CPLUSPLUSFLAGS' => '$(inherited) -flto',
    'OTHER_LDFLAGS' => '$(inherited) -flto',
    # iOS arm64: no POSIX shm in the sandbox, NEON (not dotprod, to keep
    # A11/iPhone 8 support at the iOS 16.4 deployment target).
    'GCC_PREPROCESSOR_DEFINITIONS' => '$(inherited) PIKAFISH_NO_SHM=1 USE_NEON=8 IS_64BIT=1'
  }
  model_version = ENV['XQ_EXPERIMENTAL_NNUE']
  if %w[1 2 3 4].include?(model_version)
    s.resources = "models/xiangqi-v#{model_version}.nnue"
    config['GCC_PREPROCESSOR_DEFINITIONS'] += " XQ_BUNDLED_NNUE=#{model_version}"
  end
  s.pod_target_xcconfig = config
end
