# Porting Beryl to Windows and Linux

The app was written with this in mind, but only the Mac version exists. Nothing below has been built or tried; it is what the code asks for.

## What stays as it is

- `app/`: the whole interface, the queue, the settings, the link to the browser. It already looks for `lada-engine.exe` on Windows and shows `Ctrl` instead of `⌘`.
- `extension/`: Chrome is the same everywhere.
- `engine/src/speech/*.cpp`: the two programs that make subtitles. whisper.cpp and llama.cpp run on Windows and Linux too, with CUDA, Vulkan or only the processor (`GGML_CUDA`, `GGML_VULKAN`). To change: `pthread_set_qos_class_self_np` (priority), `_exit`, and `.exe` in `speech.js`. On a processor alone, take a smaller speech model.
- Videos from websites: `program.js` knows the names of yt-dlp for Windows and Linux. Where there is no `beryl-script`, it lets Electron run YouTube's JavaScript as Node. For that Electron's switch `runAsNode` has to stay on, which `app/electron-builder.config.mjs` turns off; or put QuickJS there and give its path as `script`.
- `engine/src/*.cpp`: reading, tracking, windows, blending masks, finished video, writing files, the protocol. Plain C++20 and FFmpeg.
- `tests/`: all but `reader.mm` and `feed.mm`, which look into the Mac's picture buffers.

## What has to be written

One class: `Backend` in `engine/src/backend.h`, and `makeBackend` that creates it. It hides decoder, networks and graphics chip from the rest. The Mac's is in `engine/src/apple` (about 800 lines, many of them long).

| Function | What it does | Hints |
|---|---|---|
| `load`, `setDetector` | Load the models, report progress | |
| `findDecoder`, `setupDecoder` | FFmpeg's decoder and its hardware set-up | D3D11VA or NVDEC on Windows, VAAPI or NVDEC on Linux. Returning `false` decodes on the processor, which is a fine start |
| `makeDecoder` | A decoder of the system's own | Optional: return null |
| `wrap` | A decoded picture as a `Frame` | Keep it on the graphics chip if it is there already |
| `analyse` | Run the detector on one picture, from several threads | Decoding its output (`decode()` in `backend.mm`) is plain C++ and can move to a shared file |
| `capture` | Copy the surroundings of a mosaic, so the full picture can go | |
| `makeChain`, `restore` | Run the restoration network on a window; hand its memory to the next | The heart of the work, see below |
| `composite` | Draw patches into a picture, for converted files and finished video | Same formula as `patch_f` in `gpu.metal` and `PATCH` in `render.js` |
| `makePictures` | Super-resolution and 60 fps: a `PictureMaker` that prepares a picture, enlarges it, and makes one between two | Optional: without it the app says that this computer can not do them. `Enhancer` decides which pictures are wanted and keeps them in order |
| `setupEncoder`, `toEncoder` | FFmpeg's encoder: NVENC, AMF, QSV, VAAPI, or x264/x265 | x264 and x265 are not in the FFmpeg that `deps.sh` makes |
| `stayAwake`, `trim` | Keep the computer awake while converting; free memory | |
| `readText`, `languageOf`, `fontFiles` | For subtitles: text in an old encoding, the language of a text, the files of an installed font | All optional: return nothing. ICU can do the first; DirectWrite or Fontconfig the last |

`backend.h` says for each what it may assume, and which are called from several threads.

And one function outside the class: `lockDown`, which gives up the network, the person's files and starting programs before video from the web is read. On Linux that is Landlock and seccomp, on Windows an AppContainer or a restricted token, which the app has to set up when it starts the engine. **Without it, leave "Videos in Chrome" out.** `serve --locked 1` refuses to start when `lockDown` fails.

## The networks on other chips

**Detector.** An ordinary YOLO11 segmentation network. The class `Raw` in `convert_detector.py` cuts off its last step; exported to ONNX it should run in ONNX Runtime (CUDA, DirectML, OpenVINO) or TensorRT. Inputs and outputs are described at the top of that file.

**Restoration.** `refnet.py` is the network in plain PyTorch, without Lada's other dependencies. It is also the reference to compare numbers with. Its one unusual step is the deformable convolution. Two ways:

1. *One piece.* A runtime that knows deformable convolution (ONNX has it as `DeformConv` since version 19 of its operators; check that the runtime has it for the chip in question). Least work, and with a strong graphics chip probably fast enough.
2. *Split, as here.* Convolutions in one runtime, the deformable step as a shader or CUDA kernel of its own. `convert_restorer.py` shows where to cut, `gpu.metal` (`dcn`, `warp_feat`, `compose_flow`) has the kernels, in about 50 lines.

**Super-resolution and 60 fps.** `convert_enhancer.py` writes out both networks operation by operation, so it is also their description. QuickSRNet is a few plain convolutions. RIFE's shifting of pictures by the motion found so far (`gpu.metal`) is ordinary bilinear sampling; [Practical-RIFE](https://github.com/hzwer/Practical-RIFE) has it in one piece, and there are ONNX versions of it.

The Mac needs four windows at once because two chips share the work. With one graphics chip doing everything, one or two windows (`--lanes`) may be best. Measure.

**How fast is fast enough?** One mosaic at 30 pictures a second needs 30 patches a second, plus the detector on every picture. The M2 Pro manages about 120 patches. Below about 40, playback will have to wait now and then; converting works at any speed.

## Places in the shared code that assume a Mac or Linux

| File | What | Windows |
|---|---|---|
| `main.cpp` | `exeDir()` | `GetModuleFileNameW` (Linux is handled) |
| `main.cpp` | `dup`, `dup2`, `_exit`, `SIGPIPE` | `_dup`, `_dup2`, `_exit`; no `SIGPIPE`. Set standard input and output to binary (`_setmode`), or the protocol breaks |
| `server.cpp` | `write`, `EINTR` | `_write` |
| `media.cpp` | `stat` in `stamp()` | `_stat64` |
| `exporter.cpp` | `rename`, `unlink` | `rename` does not replace an existing file: `MoveFileExW` |
| everywhere | Paths are UTF-8 | FFmpeg expects UTF-8 on Windows too, the C library and `main`'s arguments do not. Simplest: a manifest that sets the UTF-8 code page (Windows 10 1903 and later) |

`build.sh` is for the Mac. A CMake file for the shared part, plus one backend each, would be the usual way.

## The app

- **Finished video is HEVC**, too, and up to 4K with 60 pictures a second. Where the page or the extension can not play that, `stream.cpp` needs another encoder (H.264 or AV1 of the graphics chip).
- **The link from the browser** (`beryl://`, for "Open Beryl" in the extension's window) is set up in the Mac's `Info.plist`. Elsewhere: `app.setAsDefaultProtocolClient`, or the installer.
- **HEVC.** Chromium plays it on the Mac everywhere, on Windows and Linux only with hardware that can. If the page cannot play a file, it asks the engine for a stream, but the engine then copies HEVC as it is. On such computers `copyVideo` in `stream.cpp` has to be false for formats the page cannot play; `MediaSource.isTypeSupported` in the page can tell.
- **Packaging.** electron-builder packs the app (`app/electron-builder.config.mjs`), and can do so for Windows (NSIS) and Linux (AppImage, deb) too. To add: their part of the settings, an `.ico` and `.png`s made from `app/assets/icon.svg`, and a line for each in `.github/workflows/desktop.yml`.
- **Colours.** That full-range video arrives as limited range (`view.full`) was seen on the Mac. `player.mjs colour` shows whether it is so elsewhere.

## An order that keeps something working

1. Build the shared code with a backend that decodes on the processor and finds nothing. `probe`, `thumb` and playing without restoration work.
2. Add the detector and compare its boxes with the Mac's.
3. Add the restoration in the simplest form and compare pictures with `refnet.py`.
4. Add `composite` and the encoder; `ONLY=convert scripts/test.sh` checks the files.
5. Run the other tests, then measure with `lada-engine bench` and speed up what is slowest.

**Please keep the rule** that mosaics over heads and faces are left alone (`Tracker::push`). It sits in the shared code, so a new backend gets it for free.
