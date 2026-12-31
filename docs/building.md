# Building Beryl

## On a Mac

What is needed:

- A Mac with Apple silicon and macOS 15 or later
- Xcode with its command line tools and the Metal toolchain (`xcodebuild -downloadComponent MetalToolchain`)
- `python3` (comes with the command line tools)
- For packing the app: Node 24 or later. If there is none, `package.sh` fetches one for itself

```sh
scripts/run.sh [VIDEO...]        # builds what is missing and starts the app from this folder
engine/build.sh                  # only the engine and its four small programs, into engine/dist
scripts/package.sh               # Beryl.app in dist/
scripts/package.sh --install     # the same, and a copy in /Applications
```

Quit the installed app before `--install`.

On a Mac with an Intel chip these scripts do not work, but the way for Linux does: only the command line tools are needed, `engine/build.sh` takes about half an hour the first time, and then `npm` does the rest.

## On Linux

Ubuntu 22.04 or newer, or another Linux of that age. Node 24 or later, and:

```sh
sudo apt install g++ make nasm unzip python3-venv zlib1g-dev libbz2-dev libvulkan-dev
engine/build.sh                                   # the engine and its two small programs
cd app && npm ci && npx install-electron
npm start                                         # run the app from this folder
npm run dist                                      # an AppImage and a .deb in dist/
```

What is built there runs on every Linux that is as old or newer.

## On Windows

Windows 10 or newer on an Intel or AMD processor. [MSYS2](https://www.msys2.org), Node 24 or later, and in the CLANG64 shell of MSYS2:

```sh
pacman -S make diffutils unzip python mingw-w64-clang-x86_64-{clang,lld,llvm-tools,cmake,ninja,meson,nasm,pkgconf,zlib,bzip2,vulkan-loader}
engine/build.sh
```

Then in any shell:

```sh
cd app
npm ci
npx install-electron
npm start                                         # run the app from this folder
npm run dist                                      # an installer in dist/
```

## The engine by itself

It also works without the app. This makes a restored copy, twice as large and with 60 pictures a second:

```sh
engine/dist/lada-engine convert in.mp4 out.mp4 --upscale 1 --smooth 1
```

## What is fetched

The first build fetches what it needs and checks each part against a fixed SHA-256 sum: FFmpeg 9.1, dav1d 1.5.5, whisper.cpp 1.9.6 and llama.cpp 1.2.0 as source code (compiled into `engine/deps`, about 5 minutes on a Mac), the converted models (into `engine/resources`, 75 MB) and Electron 45.8.2 (into `build/`, about 110 MB). For Apple's chips also MLX 0.33.0, with JSON for Modern C++, {fmt} and Apple's metal-cpp, for FlashVSR. For all but Apple's chips also ncnn, x264 and x265, for Windows and Linux a compiler for programs that run on graphics chips, and for Intel Macs MoltenVK; there it takes about half an hour. Packing adds electron-builder (into `app/node_modules`). Later builds need no internet connection. `engine/deps`, `engine/resources`, `engine/build*`, `engine/dist*`, `app/node_modules`, `build/` and `dist/` can be deleted at any time; they are made again when needed.

The settings, the history and all that the app fetches later live in one folder and survive an update:

| | |
|---|---|
| Mac | `~/Library/Application Support/Beryl` |
| Windows | `%APPDATA%\Beryl` |
| Linux | `~/.config/Beryl` |

Until version 1.1 the app was called Lada Player: at its first start under the new name it moves `lada-player.json` out of the old folder. A `Chrome extension` folder that is there already stays there, because Chrome loads it from that place, and keeps getting the updates. The engine is still called `lada-engine`.

libass, which draws styled subtitles, is in the source already (`app/ui/jassub`), as WebAssembly made by the JASSUB project. `scripts/jassub.sh` puts it there again, or a newer one.

yt-dlp, which finds and downloads videos on websites, is not in this folder nor in the app. The app fetches it when a link is first opened, into `yt-dlp` in the folder with the settings, checks the signature of its makers with the key in `app/main/program.js`, and looks for a newer one once a day, or when a website does not work. The folder can be deleted at any time.

The extension for Chrome needs no building. The app carries `extension/` along and copies it, with `app/ui/stream.js`, to `Chrome extension` in the folder with the settings: when someone presses "Show in Finder", and from then on at each start. **After a change to the extension, raise `version` in `extension/manifest.json`.** That is how Chrome's copy notices that it has to load itself again. `key` in that file fixes the extension's id, which the app checks (`EXTENSION` in `link.js`); change neither, or both.

### Settings for development

| Variable | Effect |
|---|---|
| `LADA_PROFILE=folder` | Use a profile of its own instead of the real settings and history |
| `LADA_HIDDEN=1` | Do not show the window, nor the extension's folder |
| `LADA_LOG=1` | Print what the engine says |
| `BERYL_UPDATES=http://127.0.0.1:PORT` | Look for new versions on a server on this computer |
| `LADA_ENGINE=folder` | Use the engine in that folder (only when run from the source, never in the packaged app) |
| `BERYL_MODELS=folder` | Where the models for making subtitles and for FlashVSR are, or are downloaded to |
| `BERYL_PROGRAM=folder` | The same for yt-dlp. Tests take one that is there already, instead of 55 MB for each |
| `BERYL_TV=host:port`, `BERYL_AIRPLAY=file` | Look for a Chromecast only there, and take this instead of the library for AirPlay (only when run from the source). The tests set them, so that they never reach somebody's TV |
| `BERYL_GPU=n`, `BERYL_VULKAN=file` | Which graphics chip and which driver to use, on Windows, Linux and Intel Macs |
| `LADA_TRACE=1`, `LADA_VT_FAIL=n` | Test build of the engine only: a time line of its work; let VideoToolbox fail at packet n |

## Tests

Four of them run everywhere, in a minute or two each: `node tests/packed.mjs` tries a packed app (see [Making a version](releasing.md)), `node tests/tour.mjs` the tour, `node tests/locked.mjs` the engine for videos from web pages, `node tests/command.mjs` the command for a terminal. `tests/intel.sh` needs a Linux with an x86-64 processor, and Docker: it hands all programs for the graphics chip to Intel's real driver, with a stand-in for the chip ([what that shows](windows-and-linux.md#what-was-tried-and-what-was-not)). The others were written for a Mac:

```sh
pip install av opencv-python-headless numpy
scripts/test.sh SOME-VIDEO.mp4 [SECOND.mp4 THIRD.mp4]
```

Any ordinary videos of 10 seconds or more will do; the clips are made from them. Everything together takes about 12 minutes. `browser` uses the installed Chrome (`CHROME=...` for another), hidden and with an empty profile of its own; quit Beryl for it, because only one app can answer the extension. It rebuilds the usual ways in which websites embed a video; `tests/browser.mjs CLIP PIECES all` tries all 20. `ONLY=convert,seek` runs parts, `CLIPS=folder` keeps the clips for the next time, `PYTHON=...` chooses the Python. `APP=/Applications/Beryl.app/Contents/MacOS/Beryl` tests a packaged app; for that, use a copy with the test engine inside (see the notes at the top of `scripts/test.sh`).

`ELECTRON_RUN_AS_NODE=1 $(scripts/electron.sh) tests/look.mjs FOLDER VIDEO` saves a picture of every screen into an existing folder.

## The models

`engine/deps.sh` fetches the converted models from [huggingface.co/algoprog/beryl-models](https://huggingface.co/algoprog/beryl-models) into `engine/resources/models`, so nothing has to be done to build the app. They were made from three files of the Lada project on [Hugging Face](https://huggingface.co/ladaapp/lada):

| File | SHA-256 |
|---|---|
| `lada_mosaic_detection_model_v4_fast.pt` | `9a6b660d1d3e3797d39515e08b0e72fcc59815f38279faa7a4ab374ab2c1e3b4` |
| `lada_mosaic_detection_model_v4_accurate.pt` | `c244d7e49d8f88e264b8dc15f91fb21f5908ad8fb6f300b7bc88462d0801bc1f` |
| `lada_mosaic_restoration_model_generic_v1.2.pth` | `d404152576ce64fb5b2f315c03062709dac4f5f8548934866cd01c823c8104ee` |

To make them again, or to convert a newer version:

```sh
python3.12 -m venv v && v/bin/pip install torch torchvision coremltools ultralytics
v/bin/python engine/models/convert_restorer.py lada_mosaic_restoration_model_generic_v1.2.pth engine/resources/models
v/bin/python engine/models/convert_detector.py lada_mosaic_detection_model_v4_fast.pt engine/resources/models/detector_fast
v/bin/python engine/models/convert_detector.py lada_mosaic_detection_model_v4_accurate.pt engine/resources/models/detector_accurate
```

This takes under a minute. With torch 2.16.0, coremltools 9.0 and ultralytics 8.4.254 the result was identical, byte for byte, to the files in this folder. `.pt` and `.pth` files can contain programs that run when they are opened: only use them from a source you trust.

To let others build with new ones: raise the number in `engine/resources/models/version`, pack the folder, upload it under a new tag, and change name, tag and sum in `engine/deps.sh` and `engine/deps.sha256`.

A new model of the same design only needs this conversion. Another design needs changes in `restorer.mm` or in `decode()` in `backend.mm`.

Super-resolution and 60 fps use three more:

| File | SHA-256 |
|---|---|
| [`quicksrnet_small_2x_checkpoint_float32.pth.tar`](https://github.com/quic/aimet-model-zoo/releases/download/phase_2_january_artifacts/quicksrnet_small_2x_checkpoint_float32.pth.tar) | `d95d70f1d2366cb9c28d99f8c7aa5bb07e1ffeaf5d7e30d9c66ab0fa28c6d0f8` |
| [`quicksrnet_medium_2x_checkpoint_float32.pth.tar`](https://github.com/quic/aimet-model-zoo/releases/download/phase_2_january_artifacts/quicksrnet_medium_2x_checkpoint_float32.pth.tar) | `a0d176b40a649e45a176c3b53f45e0237015f4f2c17b157ef5c81e38c4442a0d` |
| [`flownet_v4.25.lite.pkl`](https://github.com/HolyWu/vs-rife/releases/download/model/flownet_v4.25.lite.pkl) | `81cdba223fe72a120130cc8552e5d2ecac824259d406f0c15323b3decf96b8b1` |

```sh
v/bin/python engine/models/convert_enhancer.py quicksrnet_small_2x_checkpoint_float32.pth.tar quicksrnet_medium_2x_checkpoint_float32.pth.tar flownet_v4.25.lite.pkl engine/resources/models
```

And one that draws the fine lines of small files again:

| File | SHA-256 |
|---|---|
| [`realesr-general-x4v3.pth`](https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth) | `8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292` |

```sh
v/bin/python engine/models/convert_finer.py realesr-general-x4v3.pth engine/resources/models
```

The ones for Windows, Linux and Intel Macs are made from the same seven files. They take the place of the Mac's in this folder; both have the name of their kind and a number in its file `version` (`core-ml-2`, `vulkan-2`):

```sh
v/bin/python engine/models/convert_vulkan.py FOLDER-WITH-THE-SEVEN-FILES engine/resources/models
```

`convert_enhancer.py` and `convert_finer.py` check the sums and read nothing but the numbers from the files, so they need no torch, and nothing in them can run. Convert on the kind of Mac the app will run on, and compare: the Neural Engine can get a network wrong that is right on the processor (see "Easy to get wrong" in [How it works](how-it-works.md)).

### The models that make subtitles

They are not in this folder, nor in the app: 1.9 GB that many people never need. The app downloads them when subtitles are first made, into `models` in the folder with the settings, and checks their sums (`app/main/models.js`). They can be deleted there at any time.

| File | SHA-256 |
|---|---|
| `ggml-large-v3-turbo-q5_0.bin` | `394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2` |
| `ggml-silero-v6.2.0.bin` | `2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987` |
| `Index-Translate-2B.Q4_K_M.gguf` | `044b313d29342bd3b2c77cbb64023ca0d209bd9b3247763f9d162767ef2d746a` |

They come from [huggingface.co/algoprog/subtitle-models](https://huggingface.co/algoprog/subtitle-models), at the tag `v1`: unchanged copies of what others published, so nothing had to be converted. If a file is missing there, the app takes it from where it was first published. To use another model: upload it, give the repository a new tag, and change address, size and sum in `models.js`. Another speech model also needs its own `dtw_aheads_preset` in `listen.cpp`, for the times of the words; another translation model needs its own way of asking (`ask` in `speech.js`).

### The model for FlashVSR

It is not in the app either: 1.9 GB, which the app downloads when FlashVSR is first used, into the same folder.

| File | SHA-256 |
|---|---|
| `flashvsr-plus-turbo-8bit.safetensors` | `b973c29e1969b4d59cfab35e0b859e10597c2cb324725d4070683e4b6e91bf57` |

It lies at [huggingface.co/algoprog/FlashVSR-Plus-Turbo-MLX](https://huggingface.co/algoprog/FlashVSR-Plus-Turbo-MLX), at the tag `v1`, and was made from the files of its authors: `turbo/dit.safetensors`, `turbo/lq_proj_in.safetensors` and `TCDecoder.ckpt` from [huggingface.co/ruchangyao/FlashVSR_plus](https://huggingface.co/ruchangyao/FlashVSR_plus) (revision `1168fe35adad72cd7d4d51a0289591d6b0186f3e`), and `prompt_tensor/posi_prompt.pth` from [their program](https://github.com/OpenImagingLab/FlashVSR_Plus). Their sums are in the script and on that page.

```sh
v/bin/pip install torch numpy safetensors mlx
v/bin/python engine/models/convert_flashvsr.py FOLDER-WITH-THE-THREE posi_prompt.pth flashvsr-plus-turbo-8bit.safetensors
```

That takes about a minute and gives exactly the same file. To try it without the app:

```sh
engine/dist/lada-engine convert in.mp4 out.mp4 --redraw flashvsr-plus-turbo-8bit.safetensors --pieces an-empty-folder --box 1280x720
```

## Giving the app to other people

The Mac app that `package.sh` makes is signed for this Mac only; on another one macOS refuses to open it. The apps for other people are made, signed and tried on GitHub's computers: see [Making a version](releasing.md).

The licence (AGPL 3.0) asks you to pass on the source code with the app. It is inside already: `licenses/source.tar.gz` (in `Contents/Resources` on a Mac, in `resources` elsewhere), next to the licences of all parts. If you change the app, the archive contains your changes, because it is made fresh each time.
