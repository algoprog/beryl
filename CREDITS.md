# Credits and licences

Beryl is free software under the [GNU Affero General Public License 3.0](LICENSE.md). It is an unofficial app: it is not made or endorsed by the authors of the projects below.

| Part | What it is used for | Licence |
|---|---|---|
| [Lada](https://github.com/ladaapp/lada) | The mosaic detection models (v4 fast and accurate) and the restoration model (generic v1.2), converted to run on Apple silicon; the approach as a whole | AGPL-3.0 |
| [BasicVSR++](https://ckkelvinchan.github.io/projects/BasicVSR++), through [MMagic](https://github.com/open-mmlab/mmagic) | The design of the restoration network | [Apache-2.0](licenses/Apache-2.0.txt) |
| [Ultralytics YOLO](https://github.com/ultralytics/ultralytics) | The design of the detection network | AGPL-3.0 |
| [QuickSRNet](https://arxiv.org/abs/2303.04336), from Qualcomm's [AIMET Model Zoo](https://github.com/quic/aimet-model-zoo) | Super-resolution: the small and medium networks, converted | [BSD 3-Clause](licenses/QuickSRNet.txt) |
| [RIFE](https://github.com/hzwer/Practical-RIFE) 4.25 lite, as published with [vs-rife](https://github.com/HolyWu/vs-rife) | 60 fps: the network that finds the motion between two pictures, converted | [MIT](licenses/RIFE.txt) |
| [FFmpeg](https://ffmpeg.org) 9.1, built with its GPL parts | Reading and writing files, decoding and encoding | [GPL-3.0](licenses/GPL-3.0.txt) |
| [dav1d](https://code.videolan.org/videolan/dav1d) 1.5.5 | Decoding AV1 | [BSD 2-Clause](licenses/dav1d.txt) |
| [libass](https://github.com/libass/libass) with FreeType, FriBidi, HarfBuzz and Brotli, as built in [JASSUB](https://github.com/ThaUnknown/jassub) 2.5.39 | Drawing styled subtitles | [ISC, MIT, FreeType License, LGPL 2.1](licenses/JASSUB.txt) |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) 1.9.6 and [llama.cpp](https://github.com/ggml-org/llama.cpp) 1.2.0 | Running the three models below | [MIT](licenses/ggml.txt) |
| [Electron](https://www.electronjs.org) 45.8.2, with Chromium and Node.js | The window and the player | MIT and others, listed inside the app |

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

The extension for Chrome is part of this app and has no parts from others.

The app contains its own source code (`Contents/Resources/licenses/source.tar.gz`). The exact versions of FFmpeg, dav1d, whisper.cpp and llama.cpp, where they come from and how they are built are in `engine/deps.sh`; `scripts/jassub.sh` says the same for JASSUB.
