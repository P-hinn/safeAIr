import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const cache = join(root, '.cache')
const runtime = join(root, '.stage', 'runtime')
const services = join(root, '..', '..', 'services')

// The install-only builds of CPython are relocatable. Never use a developer's
// Python installation, virtual environment or package search path at runtime.
const version = '3.12.16+20261215'
const targets = {
  'darwin-arm64': ['aarch64-apple-darwin', '608715a9847420a9928bdf8d2fb8138b85fdd688880a5f957c25513160597255'],
  'darwin-x64': ['x86_64-apple-darwin', 'c6383b7e07bfda82bde259e716b1a66b57e794601bc883c4a60a14d5685fa995'],
  'win32-x64': ['x86_64-pc-windows-msvc', '51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da']
}
const models = {
  en_core_web_sm: '1932429db727d4bff3deed6b34cfc05df17794f4a52eeb26cf8928f7c1a0fb85',
  de_core_news_sm: 'fec69fec52b1780f2d269d5af7582a5e28028738bd3190532459aeb473bfa3e7'
}

async function download(base, name, sha256, filename = encodeURIComponent(name)) {
  const file = join(cache, name)
  async function valid(path) {
    if (!existsSync(path)) return false
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    return hash.digest('hex') === sha256
  }
  if (!await valid(file)) {
    console.log('Downloading ' + name)
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetch(base + filename, { signal: AbortSignal.timeout(600_000) })
        if (!response.ok) throw Error('Download ' + name + ': HTTP ' + response.status)
        await pipeline(response.body, createWriteStream(file + '.part'))
        if (!await valid(file + '.part')) throw Error('SHA-256 mismatch: ' + name)
        renameSync(file + '.part', file)
        break
      } catch (error) {
        rmSync(file + '.part', { force:true })
        if (attempt === 3) throw error
        await new Promise(done => setTimeout(done, 2_000 * attempt))
      }
    }
  }
  return file
}

const platform = targets[process.platform + '-' + process.arch]
if (!platform) throw Error('Build on an x64 Windows or arm64/x64 macOS machine.')
mkdirSync(cache, { recursive: true })
const archive = await download(
  'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/',
  'cpython-' + version + '-' + platform[0] + '-install_only_stripped.tar.gz', platform[1]
)
const wheels = await Promise.all(Object.entries(models).map(([name, hash]) => download(
  'https://github.com/explosion/spacy-models/releases/download/' + name + '-3.8.0/',
  name + '-3.8.0-py3-none-any.whl', hash
)))
const modelName = 'Qwen3-0.6B-Q8_0.gguf'
const model = await download(
  'https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/resolve/23749fefcc72300e3a2ad315e1317431b06b590a/',
  modelName, '9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031'
)
const speech = await download(
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/',
  'ggml-base-q5_1.bin', '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898'
)
const whisper = await download(
  'https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/', 'whisper-1.9.6.tar.gz',
  '7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445', 'v1.9.6'
)

rmSync(runtime, { recursive: true, force: true })
mkdirSync(runtime, { recursive: true })
execFileSync('tar', ['-xzf', archive, '-C', runtime], { stdio: 'inherit' })
const windows = process.platform === 'win32'
const cpu = [
  '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF', '-DGGML_CCACHE=OFF', '-DGGML_METAL=OFF',
  ...(windows ? ['-DGGML_AVX2=OFF', '-DGGML_FMA=OFF', '-DGGML_F16C=OFF', '-DGGML_AVX=OFF']
    : ['-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0'])
]
const cores = process.env.CMAKE_BUILD_PARALLEL_LEVEL || '4'
const python = join(runtime, 'python', windows ? 'python.exe' : 'bin/python3.12')
const packages = join(runtime, 'packages')
const install = [
  'pip', 'install', '--python', python, '--target', packages, '--no-deps', '--link-mode', 'copy',
  '--no-config', '--no-python-downloads', '--no-progress'
]
execFileSync('uv', [...install, '--only-binary', ':all:', '--require-hashes', '-r', join(root, 'build/runtime.lock')], {stdio: 'inherit'})
execFileSync('uv', [...install, ...wheels], {stdio: 'inherit'})
execFileSync('uv', [...install, '--no-cache', '--require-hashes', '-r', join(root, 'build/inference.lock')], {
  stdio: 'inherit',
  env: {
    ...process.env,
    CMAKE_BUILD_PARALLEL_LEVEL: cores,
    CMAKE_ARGS: [...cpu, '-DLLAMA_CURL=OFF'].join(' '),
    ...(!windows && { MACOSX_DEPLOYMENT_TARGET: '14.0' })
  }
})
cpSync(model, join(runtime, 'models', modelName))
cpSync(speech, join(runtime, 'models/ggml-base-q5_1.bin'))
// Compile only the offline CLI. No server, microphones, model downloads
// or external media libraries. The test WAV stays outside the installer.
const source = join(root, '.stage', 'whisper.cpp-1.9.6')
const build = join(root, '.stage', 'whisper-build')
rmSync(source, {force:true, recursive:true})
rmSync(build, {force:true, recursive:true})
execFileSync('tar', ['-xzf', whisper, '-C', join(root, '.stage')], {stdio:'inherit'})
execFileSync('cmake', [
  '-S', source, '-B', build, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF',
  '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_SERVER=OFF', '-DWHISPER_CURL=OFF', ...cpu
], {stdio:'inherit'})
execFileSync('cmake', ['--build', build, '--target', 'whisper-cli', '--parallel', cores], {stdio:'inherit'})
const binary = windows ? 'whisper-cli.exe' : 'whisper-cli'
cpSync(join(build, 'bin', binary), join(runtime, 'python', binary))
cpSync(join(source, 'samples/jfk.wav'), join(root, '.stage', 'speech-test.wav'))
cpSync(join(root, 'licenses'), join(runtime, 'licenses'), {recursive:true})
// No pip, package-manager entry points or absolute build-machine shebangs.
for (const path of ['bin', 'Scripts', 'lib', 'include']) rmSync(join(packages, path), { recursive: true, force: true })
for (const path of readdirSync(packages).filter(p => p.endsWith('.dist-info'))) {
  rmSync(join(packages, path, 'direct_url.json'), {force:true})
}
if (windows) {
  // App-local C++ runtime for the native inference and language modules.
  // Nothing is registered system-wide and no separate setup is required.
  const redist = join(process.env.VCToolsRedistDir, 'x64')
  const crt = readdirSync(redist).find(path => /^Microsoft\.VC\d+\.CRT$/i.test(path))
  if (!crt) throw Error('C++ redistributable libraries missing. Use a Visual Studio x64 developer prompt.')
  const source = join(redist, crt)
  for (const dll of readdirSync(source).filter(name => name.endsWith('.dll'))) {
    cpSync(join(source, dll), join(runtime, 'python', dll))
  }
} else {
  for (const path of readdirSync(join(runtime, 'python/bin'))) {
    if (path !== 'python3.12') rmSync(join(runtime, 'python/bin', path))
  }
}
for (const path of windows ? ['Lib/site-packages', 'Scripts'] : ['lib/python3.12/site-packages']) {
  rmSync(join(runtime, 'python', path), { recursive: true, force: true })
}
for (const name of ['pii-service', 'guardrails-service', 'moderation-service', 'orchestrator']) {
  const dest = name.replace('-service', '')
  cpSync(join(services, name, 'app'), join(runtime, 'modules', dest), {
    recursive: true, filter: path => !path.endsWith('__pycache__') && !path.endsWith('.pyc')
  })
}
cpSync(join(root, 'src/server.py'), join(runtime, 'server.py'))
cpSync(join(root, 'src/assistant.py'), join(runtime, 'modules/assistant.py'))
cpSync(join(root, 'src/process_tools.py'), join(runtime, 'modules/process_tools.py'))
execFileSync(python, ['-I', '-B', '-X', 'utf8', '-c', [
  'import sys, importlib.metadata as md',
  'sys.path.insert(0,sys.argv[1])',
  'import fastapi, httpx, spacy, scrubadub, de_core_news_sm, en_core_web_sm, llama_cpp',
  'print(sys.version, "spaCy", spacy.__version__, "Presidio", md.version("presidio-analyzer"))'
].join(';'), packages], {stdio: 'inherit'})
