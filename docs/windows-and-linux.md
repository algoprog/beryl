# Beryl on Windows, Linux and Macs with Intel chips

The app, the extension, the protocol and most of the engine are the same on every system. This page is about what is not, and about what has been tried and what has not. A Mac with an Intel chip has the engine of the third column: see [below](#macs-with-intel-chips).

## What is different

| | On a Mac with an Apple chip | On Windows and Linux |
|---|---|---|
| The networks | Core ML on the Neural Engine, Metal on the graphics chip | [ncnn](https://github.com/Tencent/ncnn) on any graphics chip with Vulkan |
| Reading video | VideoToolbox, else FFmpeg | FFmpeg, on the processor |
| Writing video | VideoToolbox | The graphics chip (NVENC, AMF, or Windows' own Media Foundation), else x264 and x265 on the processor |
| Pictures on their way | Stay on the graphics chip | Lie in the computer's memory; the chip is sent what it has to see |
| Subtitles from what is said | Metal | Vulkan, else the processor |
| FlashVSR | `beryl-redraw`, with MLX on the graphics chip | Not there: MLX works on Apple's chips only |
| The JavaScript of YouTube | `beryl-script` | The app itself, which can run as Node |
| The lock around the engine for Chrome | Seatbelt | Landlock and seccomp on Linux, an AppContainer on Windows |
| On a TV | AirPlay and Chromecast | Chromecast. The firewall of Windows asks the first time, because the TV fetches the video from this computer |
| A new version | A script swaps the app | The same script for an AppImage, the installer on Windows, the system's package manager for the .deb |
| [The command `beryl`](guide/command-line.md) | A small script in the app. The settings put a link to it into `/usr/local/bin` | The installer on Windows and the .deb do that by themselves, the settings of the AppImage put a link into `~/.local/bin`. On Windows it is a small program of its own ([below](#the-command)) |
| Without a window | Beryl stays in the Dock while videos in Chrome are on | On Windows an icon next to the clock (`corner()` in `main.js`); on Linux, where not every desktop has a place for one, closing the window ends Beryl |
| Text in old encodings, the language of a text, installed fonts | macOS | iconv or Windows; a short list of common words for each language; Fontconfig or Windows' list of fonts |

The second column is `engine/src/apple`, the third `engine/src/vulkan` and the parts of `engine/src/system.cpp` for each system. Both backends fill in the same class, `Backend` in `engine/src/backend.h`.

## What it needs

- Windows 10 (version 1903) or newer, or a Linux from 2022 or newer (glibc 2.35), on a processor from the last fifteen years (x86-64-v2). On Linux also ARM with 64 bits.
- A graphics chip with a Vulkan driver, for restoring, super-resolution and 60 fps. Without one the app says so, and everything else works: playing, subtitles, links, downloads, converting to another format.
- "Videos in Chrome" on Linux needs version 5.13 or newer of the kernel with Landlock switched on, which most systems have. Where the engine can not be locked in, it does not start for the browser at all.

## Macs with Intel chips

Core ML and Metal are there too, but what the Mac's own engine asks of them is made for Apple's chips. So these Macs get the engine for Windows and Linux.

- **Vulkan:** macOS has none. [MoltenVK](https://github.com/KhronosGroup/MoltenVK), a library beside the engine, passes everything on to Metal.
- **Writing video:** VideoToolbox, when it passes the test below, else x264 and x265.
- **Subtitles from what is said** are worked out on the processor, because whisper.cpp's and llama.cpp's programs for Metal are made for Apple's chips too. That takes several times as long.
- **Text, languages, fonts, the lock, `beryl-script` and updates** are the same as on other Macs (`engine/src/apple/system.mm` and `lock.mm`).
- **It needs** macOS 15 or newer, which Intel Macs from about 2018 to 2020 can have.
- **A virtual machine,** like GitHub's Intel Macs, has only a stand-in for a graphics chip. Metal itself ends a program that asks more of it, so the engine looks first (`wholeMetal()`) and does without. Chromium draws nothing there either: the app then draws videos with a plain canvas instead of WebGL (`Plain` in `app/ui/render.js`). And macOS takes some 13 minutes to draw an app's icon, which it needs for the progress bar in the Dock: Beryl does without that bar (`worked()` in `app/main/main.js`).
- Somebody who took the version for Intel chips on a Mac with an Apple chip gets the right one with the next update.

To build it on a Mac with an Apple chip, use a copy of the project of its own, Python for Intel first in the `PATH`, and `arch -x86_64 /bin/bash engine/build.sh`. What comes out runs there through Rosetta.

## The networks

`engine/models/convert_vulkan.py` writes them for ncnn, from the same files as the Mac's. They are the same networks, cut in the same places. Four steps ncnn does not have are small programs for the chip (`kernels.h`): shifting a picture by a motion, the deformable sampling, the matching of two pictures, and the attention in the detector.

- **Half precision.** Where the chip can calculate with 16 bits, it does. That is about twice as fast.
- **Intel's chips on Linux work as wide as their driver likes.** A chip works on several numbers at a time, Intel's on 8, 16 or 32, and ncnn demands 32. The larger programs then run out of registers, and how the driver (Mesa) helps itself has a fault: it crashes, or numbers overwrite each other. On all chips from Ice Lake to Raptor Lake it crashed over `upsample` ([issue 1](https://github.com/algoprog/beryl/issues/1)). So Beryl demands nothing there (`Gpu::load` in `gpu.cpp`), and the driver takes 16 or 8. What counts on a width stays off: subgroups, which no network here needs, and cooperative matrices, which these chips only imitate. Others measured on such a chip that this is also a third faster ([ncnn 7077](https://github.com/Tencent/ncnn/pull/7077)). Xe2 (Lunar Lake, Battlemage) has whole ones, and all is as before there.
- **Everything in order.** A window is recorded ahead and sent in parts of a few pictures, so that the screen stays alive. What one window hands to the next must have been calculated before it is read: each side waits for that (`Recorder::go`), because Vulkan does not do it by itself.
- **Not too long at once.** Windows takes a chip that works on one thing for two seconds for one that is stuck, and starts it anew. The network for fine lines gets no larger squares than the chip does in 0.7 seconds, and a chip that needs 1.5 for the smallest does without (`look` in `finer.cpp`, `loadFiner` in `enhancer.cpp`).
- **A test at every start.** Drivers can calculate wrongly. So the first thing the engine does is a picture it can work out: waves, with a coarse square in them. The detector has to find the square where it is, and the restoration has to bring back the waves (`right()` in `backend.cpp`; super-resolution, 60 fps and fine lines have theirs in `enhancer.cpp`). If that fails, it is tried again with 32 bits, and if that fails too, the app says that the driver has to be renewed.
- **A driver can also take the engine down with it.** When the engine stops while it starts, the app starts it once more with `BERYL_GPU=none` (`careful` in `app/main/engine.js`). It then leaves the graphics chip alone, the app says why, and everything else works.

## The command

A terminal finds `beryl` in different ways, and what it starts is always the app itself, with `--` in front of what was typed (`app/main/command.js`).

- **Windows** gives a program either a window or a terminal, not both, and the app has a window. So `resources\bin\beryl.exe` (`engine/src/terminal/windows.cpp`) starts it, hands on what it says (but for the empty line that Electron begins with there), tells it how wide the terminal is, and passes `Ctrl+C` on by closing what it reads from. The installer calls the same program to put its folder into the person's `Path`, and to take it out again.
- **Linux without a screen:** Chromium comes up only when it is told so. The script in the app always does that, since a command shows no window. So does the script with which an AppImage starts: electron-builder writes it, and `app/bundle.mjs` adds a line.
- **In the .deb** `/usr/bin/beryl` leads to that script. With no command after it, it opens the window, as before.

## Encoders

A driver can promise an encoder that then fails, or swaps colours. So each one in a graphics chip has to pass a test first: six small pictures go through it and back through FFmpeg's decoder (`proven()` in `backend.cpp`). The first one that passes is used, else x264 or x265.

Chromium plays HEVC on Windows and Linux only with a chip that can. The page tells the engine whether it does, and otherwise gets finished video as H.264.

## The lock

`engine/src/vulkan/lock.cpp`. The engine that reads video from web pages gives up, before it reads any: the network, the person's files, and starting programs.

- **Linux:** Landlock leaves it the system's libraries and the graphics chip, seccomp takes away the calls that lead around that. It then tries to open `/` and a socket, and stops if one of them works.
- **Windows** can not lock a program that is running. So the engine starts itself a second time inside an AppContainer that has no permissions, in a job that allows no further process. The first one only waits for it.

`tests/locked.mjs` looks whether it holds.

## What was tried, and what was not

- **The pictures are the same.** The networks were compared with the original ones in PyTorch, and whole films with the Mac's engine: on average 50 to 55 dB apart, which nobody can see.
- **Every app is tried on GitHub's computers** with Windows, Linux and Intel Macs, as it was packed and as it is installed. These have no graphics chip of use, so the networks run in a program that does the work of one, for a few pictures.
- **Intel's driver for Linux is tried without the chip.** Mesa has a stand-in for the part of Linux that a driver talks to. With it `tests/intel.sh` hands all programs and networks to the real driver, as if twelve kinds of Intel's chips were there, from Skylake (2015) to Battlemage. This shows that the driver takes them. It does not show whether it calculates correctly, nor how fast.
- **No real graphics chip by Intel, AMD or NVIDIA has been seen to work yet**, only Apple's, through MoltenVK. (The first one somebody told us about, a UHD Graphics 750, made 1.16.1 crash, as above.) So nothing is known about speed. On an M2 Pro this backend restores about 20 pictures a second, a sixth of what the Mac's own does. Watching needs 30. A graphics card for games should be well above that, a small chip inside a processor will not be. Converting works at any speed.
- The same holds for encoders in graphics chips, for subtitles through Vulkan, and for the lock together with real drivers.

`lada-engine bench VIDEO` says how fast watching would run, and `LADA_LOG=1` shows what the engine says, with the results of its tests.

## Settings for trying things

| Variable | Effect |
|---|---|
| `BERYL_GPU=n` | Use graphics chip number n, also one that is only a program. `none`: leave them alone |
| `BERYL_VULKAN=file` | Use this driver instead of the system's |

## Ideas for more speed

1. Leave decoded pictures on the graphics chip (NVDEC, D3D11VA, VAAPI), as on the Mac.
2. Cooperative matrices, which newer chips have for this kind of work. ncnn uses them for some layers already, but not on Intel's chips before Xe2 (see above).
3. A runtime by the maker of the chip (TensorRT, DirectML) for the convolutions, and the deformable step beside it. The networks would have to be exported again; the cuts in `convert_vulkan.py` show where.

**Please keep the rule** that mosaics over heads and faces are left alone (`Tracker::push`). It sits in the shared code, so every backend gets it for free.
