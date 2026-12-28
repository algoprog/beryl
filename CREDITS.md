# Credits and licences

Beryl is free software under the [GNU Affero General Public License 3.0](LICENSE.md). It is an unofficial app: it is not made or endorsed by the authors of the projects below.

| Part | What it is used for | Licence |
|---|---|---|
| [Lada](https://github.com/ladaapp/lada) | The mosaic detection models (v4 fast and accurate) and the restoration model (generic v1.2), converted; the approach as a whole | AGPL-3.0 |
| [BasicVSR++](https://ckkelvinchan.github.io/projects/BasicVSR++), through [MMagic](https://github.com/open-mmlab/mmagic) | The design of the restoration network | [Apache-2.0](licenses/Apache-2.0.txt) |
| [Ultralytics YOLO](https://github.com/ultralytics/ultralytics) | The design of the detection network | AGPL-3.0 |
| [QuickSRNet](https://arxiv.org/abs/2303.04336), from Qualcomm's [AIMET Model Zoo](https://github.com/quic/aimet-model-zoo) | Super-resolution: the small and medium networks, converted | [BSD 3-Clause](licenses/QuickSRNet.txt) |
| [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN), its small network for all kinds of pictures (realesr-general-x4v3) | Small files: draws their fine lines again, converted | [BSD 3-Clause](licenses/Real-ESRGAN.txt) |
| [RIFE](https://github.com/hzwer/Practical-RIFE) 4.25 lite, as published with [vs-rife](https://github.com/HolyWu/vs-rife) | 60 fps: the network that finds the motion between two pictures, converted | [MIT](licenses/RIFE.txt) |
| [FFmpeg](https://ffmpeg.org) 9.1, built with its GPL parts | Reading and writing files, decoding and encoding | [GPL-3.0](licenses/GPL-3.0.txt) |
| [dav1d](https://code.videolan.org/videolan/dav1d) 1.5.5 | Decoding AV1 | [BSD 2-Clause](licenses/dav1d.txt) |
| [libass](https://github.com/libass/libass) with FreeType, FriBidi, HarfBuzz and Brotli, as built in [JASSUB](https://github.com/ThaUnknown/jassub) 2.5.39 | Drawing styled subtitles | [ISC, MIT, FreeType License, LGPL 2.1](licenses/JASSUB.txt) |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) 1.9.6 and [llama.cpp](https://github.com/ggml-org/llama.cpp) 1.2.0 | Running the three models below | [MIT](licenses/ggml.txt) |
| [MLX](https://github.com/ml-explore/mlx) 0.33.0, from Apple, with PocketFFT, {fmt}, JSON for Modern C++ and metal-cpp, only on Macs with Apple chips | Running FlashVSR on the graphics chip | [MIT, BSD 3-Clause, Apache-2.0](licenses/MLX.txt) |
| [Electron](https://www.electronjs.org) 45.8.2, with Chromium and Node.js | The window and the player | MIT and others, listed inside the app |

The versions for Windows, Linux and Macs with Intel chips also have:

| Part | What it is used for | Licence |
|---|---|---|
| [ncnn](https://github.com/Tencent/ncnn) 20261020 | Running the networks on graphics chips with Vulkan | [BSD 3-Clause and others](licenses/ncnn.txt) |
| [glslang](https://github.com/KhronosGroup/glslang) | Preparing programs for these chips; a part of ncnn and of llama.cpp | [BSD 3-Clause and others](licenses/glslang.txt) |
| [shaderc](https://github.com/google/shaderc) with [SPIRV-Tools](https://github.com/KhronosGroup/SPIRV-Tools), not on a Mac | The same, a part of llama.cpp | [Apache-2.0](licenses/Apache-2.0.txt) |
| [MoltenVK](https://github.com/KhronosGroup/MoltenVK) 1.4.2 with [SPIRV-Cross](https://github.com/KhronosGroup/SPIRV-Cross) and [cereal](https://github.com/USCiLab/cereal), only on a Mac | Vulkan for a Mac: it passes everything on to Metal | [Apache-2.0](licenses/Apache-2.0.txt), [BSD 3-Clause](licenses/cereal.txt) |
| [x264](https://www.videolan.org/developers/x264.html) and [x265](https://www.x265.org) 4.2 | Writing H.264 and HEVC where the graphics chip does not | [GPL-2.0 or later](licenses/GPL-2.0.txt) |
| [zlib](https://zlib.net), [bzip2](https://sourceware.org/bzip2), and the descriptions of the encoders by [NVIDIA](https://github.com/FFmpeg/nv-codec-headers) and [AMD](https://github.com/GPUOpen-LibrariesAndSDKs/AMF) | Parts of FFmpeg | [zlib, bzip2, MIT](licenses/small-parts.txt) |
| [LLVM](https://llvm.org)'s C++ library and [MinGW-w64](https://www.mingw-w64.org), only on Windows | What programs in C++ need to run | [Apache-2.0 with exceptions](licenses/LLVM.txt), [ZPL, MIT and others](licenses/MinGW-w64.txt) |

This program is not in the app either. It is downloaded from where its makers publish it, when a link is first opened, and brought up to date from there. Beryl starts it as a program of its own:

| Program | What it is used for | Licence |
|---|---|---|
| [yt-dlp](https://github.com/yt-dlp/yt-dlp), with the parts packed into it | Finding the videos on websites and downloading them | [Unlicense](https://github.com/yt-dlp/yt-dlp/blob/master/LICENSE); its parts have others, listed in its own `THIRD_PARTY_LICENSES.txt`. As a whole: GPL-3.0 or later |

Nor are these models in the app. It downloads them when subtitles are first made, unchanged, from [huggingface.co/algoprog/subtitle-models](https://huggingface.co/algoprog/subtitle-models), or from where their makers published them:

| Model | What it is used for | Licence |
|---|---|---|
| [Whisper](https://github.com/openai/whisper) large-v3-turbo, from OpenAI, [made smaller for whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp) (q5_0) | Writing down what is said | [MIT](licenses/Whisper.txt) |
| [Silero VAD](https://github.com/snakers4/silero-vad) 6.2.0, [for whisper.cpp](https://huggingface.co/ggml-org/whisper-vad) | Finding where somebody speaks | [MIT](licenses/Silero-VAD.txt) |
| [Index-Translate-2B](https://huggingface.co/IndexTeam/Index-Translate-2B-GGUF), from IndexTeam (Q4_K_M) | Translating subtitles | [Apache-2.0](licenses/Apache-2.0.txt) |

Nor is this one, only for Macs with Apple chips. The app downloads it from [huggingface.co/algoprog/FlashVSR-Plus-Turbo-MLX](https://huggingface.co/algoprog/FlashVSR-Plus-Turbo-MLX) when FlashVSR is first used:

| Model | What it is used for | Licence |
|---|---|---|
| [FlashVSR+](https://github.com/OpenImagingLab/FlashVSR_Plus) Turbo ([paper](https://arxiv.org/abs/2610.17552)), converted for MLX and made smaller (8 bits). It is based on [Wan2.1](https://huggingface.co/Wan-AI/Wan2.1-T2V-1.3B); its decoder on [TAEHV](https://github.com/madebyollin/taehv) | Drawing the pictures of a video again, larger and with more details | [Apache-2.0](licenses/Apache-2.0.txt); [MIT](licenses/TAEHV.txt) for TAEHV |

The extension for Chrome is part of this app and has no parts from others.

The app contains its own source code (`source.tar.gz` in the folder `licenses`, which lies in `Contents/Resources` on a Mac and in `resources` elsewhere). The exact versions of all these parts, where they come from and how they are built are in `engine/deps.sh`; `scripts/jassub.sh` says the same for JASSUB.
