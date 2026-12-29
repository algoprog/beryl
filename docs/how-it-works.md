# How Beryl works

Lada finds mosaics with one neural network and fills them in with another. Lada's own program runs both through PyTorch. On this Mac that gives 49 pictures a second with one mosaic: fine for converting, too little to watch 60 pictures a second or several mosaics at once. This app keeps the models and replaces everything around them, so that there is room to restore while playing, and on top of that for super-resolution and 60 pictures a second.

This page describes the Mac with an Apple chip, for which it was written and on which everything was measured. What is different elsewhere: [Beryl on Windows, Linux and Macs with Intel chips](windows-and-linux.md).

## The parts

| Folder | What it is |
|---|---|
| `app/main` | The program's outer shell (Electron): window, menus, files, conversion queue, starting the engine and starting it again after a crash; the link to the extension (`link.js`); making subtitles (`speech.js`); whole folders (`folders.js`); videos from websites (`online.js`); videos on a TV (`tv.js`); a phone as the remote (`phone.js`); the command `beryl` for a terminal (`command.js`) |
| `app/phone` | The page that a phone shows as the remote |
| `app/ui` | The page in the window: player, controls, subtitles, the panel on the right, dialogs, drawing (WebGL) |
| `extension` | The extension for Chrome: finds the video in a page, shows the improved picture over it, and has the button for downloading |
| `engine/src` | The engine (C++20): reading, tracking, windows, blending masks, finished video, writing files, the protocol |
| `engine/src/apple` | Its Apple part: VideoToolbox, Core ML on the Neural Engine, Metal on the graphics chip |
| `engine/src/vulkan` | Its part for Windows, Linux and Intel Macs: ncnn on graphics chips with Vulkan |
| `engine/src/airplay` | A small library for the app, only for Macs: Apple's player and its list of TVs |
| `engine/src/speech` | Two small programs of their own: `beryl-listen` writes down what is said, `beryl-translate` translates |
| `engine/src/script` | A third one, `beryl-script`: runs the JavaScript some websites ask for, locked in |
| `engine/src/redraw` | A fourth, `beryl-redraw`, only for Macs with Apple chips: draws pictures again with FlashVSR |
| `engine/src/terminal` | A small one, only for Windows: what a terminal starts there as `beryl` |
| `engine/resources` | The converted models, and on a Mac the compiled Metal code |
| `engine/models` | The scripts that converted the models |

The engine is a program of its own. The app starts it and talks to it over standard input and output, so a crash in one does not take the other down.

## The way of a picture

1. **Read and decode.** FFmpeg reads the file. H.264 and HEVC go to VideoToolbox directly, four pictures under way at a time; everything else goes through FFmpeg. If VideoToolbox gives up in the middle, FFmpeg takes over at the same picture.
2. **Find mosaics.** The detector looks at every picture in 640×384 (or 384×640, or 640×640) on the Neural Engine and returns boxes with outlines. A tiny grey copy of the picture is kept to notice cuts.
3. **Follow them.** The tracker turns single finds into scenes: one mosaic through time. It bridges gaps of up to a fifth of a second, looks back three pictures for an uncertain beginning, joins and splits, and ends every scene at a cut. What is found in one or two pictures only is a blink of the detector and is dropped, unless the shot itself is that short: a flash of light counts as two cuts. After a jump it also gets the pictures of the half second before the place, as far as they have to be decoded anyway (`kEarly` in `pipeline.cpp`). They are only looked at, so that a mosaic which is hard to find right there is known already, as it would be to somebody who watched the video up to there. **Mosaics over heads and faces (the detector's class 1) are dropped here and never restored.**
4. **Cut into windows.** The restoration network needs neighbouring pictures. A window has 40 pictures for watching and 60 for converting, plus a few to look ahead and to cross-fade. Right after a jump the windows are short (8 to 24), so there is something to show soon.
5. **Restore.** Each window becomes 256×256 crops that run through the network (BasicVSR++): encode, estimate motion, four passes back and forth in time, enlarge. The convolutions run on the Neural Engine; the deformable sampling between them runs in a Metal kernel. Four windows run at once, because either chip alone would wait for the other. The network's memory is handed from one window to the next, so there are no seams in time.
6. **Blend.** The result is a patch: 256×256 in the video's own colour numbers, with a soft mask that covers the mosaic and a small margin. The rest of the picture stays untouched.

The patches go either to the player, or into the pictures (with Metal) for finished video and for converted files, which VideoToolbox encodes.

## Two ways of playing

**Patches over the file.** Restoring changes a small part of some pictures. When nothing else is on, the file itself plays and the patches are drawn over it, so all the rest stays exactly as it is.

**Finished video.** Super-resolution and 60 pictures a second change every picture. Then the engine makes whole new video and the player plays that (`stream.cpp`, `enhance.cpp`, `enhancer.mm`):

1. The patches are drawn into the pictures.
2. *Super-resolution.* QuickSRNet doubles the size of the brightness, in tiles of 640×360 on the Neural Engine; colour is enlarged on the graphics chip, and the result is brought to the size of the screen. Up to about 720p at 30 pictures a second the medium network does it, above that the small one, which takes half as long. A video that is at least 87% as large as the screen is left as it is.
3. *60 pictures a second.* RIFE finds the motion between two pictures, in five looks from coarse to fine, on the Neural Engine. It looks at a working picture of at most 960×544; the shifting and blending happens at full size on the graphics chip. Every new picture is due at an exact 60th of a second (or 59.94th, for 23.976 and 29.97). Across a cut, and where one picture stands for more than a quarter of a second, nothing is made up.
4. The hardware encodes it as HEVC, with 10 bits if the video has them, in pieces of half a second or less.

Restoring keeps 4 seconds in front of this, finished video 24 seconds in front of the player. Beyond that the engine goes on restoring only, up to 5 minutes ahead, as below. Comparing with the original needs a second player, which runs beside the first (`beside.js`). The converter uses the same parts.

Changing a switch starts again from the picture on screen, which stays until the new one is there.

## The player

- The browser part of Electron plays the file itself where it can (`<video>`), with its sound. For other files (AVI, WMV, transport streams, ProRes, AC-3 sound…) the engine makes an MP4 stream on the fly: H.264, HEVC, VP9 and AV1 are copied, the rest is encoded with the hardware.
- Every picture the browser presents carries its time. The page draws it with WebGL, together with the patches of exactly that time. So the two always belong together, whatever the browser's own timing does.
- **HDR** goes to the canvas as it is stored: the canvas says that its numbers are those of PQ or HLG (`drawingBufferColorSpace`), and how bright the video can get. From there on the browser part and the screen do what they do for a `<video>` with HDR, also on a screen without it. The browser part hands every picture over with 8 bits for each colour, too few for that: a sky would show steps. The canvas has 16, and where the colours change evenly, `finer` in `render.js` works out what lies in between, never by more than half a step.
- The engine always works at least 15 seconds in front of the playhead. Beyond that the reserve counts patches, not seconds: a part without mosaics costs none, so the engine passes through it at many times real time and restores the next mosaics long before they are due, up to 5 minutes ahead. When the reserve is full, the engine rests until a tenth of it is used.
- The page keeps the finished patches in memory, 115 KB each. It uses a twentieth of the computer's memory, between 384 MB and 1.5 GB: three quarters for what comes next, the rest for jumping back. With 16 GB that is about 5,600 patches in front, or three minutes of one mosaic at 30 pictures a second.
- Playback starts when enough is finished, not when everything is. `#enough` in `player.js` compares the work per picture with the measured speed of the computer and counts how long ago the last part came. If playback ever has to wait, the next start asks for more, and so do jumps in the next half minute. Played faster, every second of video is due sooner, so all these numbers grow with the speed.
- The first sound can take long on a busy Mac. macOS ends the program that lists its sound components (`AudioComponentRegistrar`) whenever memory is short, and the next program that wants to be heard waits until the list is made again: up to twelve seconds here. So the engine asks for it as soon as Beryl is opened (`askForSound`), and the page starts the browser's own process for sound (`wakeSound`), both without touching speakers or headphones. When the playhead stands still although it should go on (`held` in `player.js`), the page shows that it is waiting.

### What comes next

- **Which files belong together** (`app/main/series.js`). From each name in the folder it takes away what only says how the file was made (1080p, x265, [Group], a year in brackets). What is left has words and numbers: names with the same words before the first number are a series, in the order of their numbers. A name that begins with a number belongs to the next one only when there is hardly a gap: "01 Welcome" and "02 Basics", but not "300" and "2001".
- **The list** (`playlist.js` in `app/ui`) is made anew for every video from its folder, until the person adds something; from then on it is theirs, is kept in the settings file, and a video that is opened goes in after the current one. The next video starts by itself only while the list repeats (`over` in `app.js`). What tells two entries apart is the path, and for websites the number of the video on its page (`keyOf`).
- **A part again and again** is `player.loop({ from, to })`. It only holds the playhead that is inside: whoever jumps out of the part is let go. It jumps back a moment before the end, on the clock of the pictures.
- **The sleep timer** (`sleep.js`) lives in the page, because it fades the sound out. Its time is a time of day, looked at five times a second: a computer that was asleep itself at that moment is not sent back to sleep when it wakes up. `player.last` keeps a video that repeats from starting again. `rest()` in `main.js` does the rest: it waits until nothing is being saved, and does not put a computer to sleep that somebody is working at.
- **Tabs of the panel:** `panel-playlist.js`, `panel-playback.js` and `panel-save.js`.

### The small player

`main/small.js` makes the window, `ui/small.js` moves the picture into it: the canvas and the subtitles themselves, from one page to the other. The `<video>`, the engine's work and all that is set stay where they are, so nothing starts anew and nothing is drawn twice. The controls of the large window work on whatever window the picture is in (`controls.place`).

- On a Mac it is a panel that does not become the program in use: only such a window is in front of other programs in full screen, and whoever writes something and pauses the video here goes on writing. The price: it hears nothing of the mouse by itself, so `main/small.js` looks eight times a second where the mouse is.
- It is dragged by its picture (`drag`), not with the system's own way of doing that, because that one swallows clicks.

### What is taken out of a video

`save.js` in `app/ui` asks where something goes, `app/main/save.js` puts it there.

- **The picture** is read from the canvas just after it is drawn, and put into its right shape.
- **A part** is cut out by the engine (`cut.cpp`) without decoding: packets are copied. A video can only begin at a whole picture. MP4 and MOV can say from where on they are to be shown (an edit list, which FFmpeg writes when times are below zero): what is needed before that comes along and is skipped. MKV and WebM can't, so the part begins earlier, and the app says by how much. At the end, a shown one may lean on pictures that come after the mark. They come along, but each is shown for a thousandth of a second only (`kMoment`), one right after the other: too short for a screen, so nobody sees what comes after the mark, not even right before a cut. Checked with 24 kinds of files, three parts each: the first picture is the right one, and in MP4 and MOV the sound is off by less than a third of a millisecond.
- **Several parts as they are** (`cut.cpp`, given `parts`). In a file made of several parts nothing can be skipped, so each begins at a whole picture and the app says beforehand how much earlier that is (`cutEarly`). Four things have to fit where two parts meet. The pictures of a part that lean on ones before its beginning are left out. Those after its end that others need pass in thousandths of a second, as above. The last picture stands until the next one would have come in the video, not for as long as its packet says; one that stands there for long, such as a slide, only up to the mark. And the sound is put where its pictures are: it has pieces of its own length, so each part keeps its own beginning, and the joint is off by at most half a piece. Chapters and subtitles move with their parts.
- **Several parts exactly by the marks** is one conversion (`Exporter::run`) with a reader for each part and one writer. The marks are first moved onto pictures (`toPictures`), so that the numbers of pictures and the times are the same as in the parts by themselves.
- **A GIF** is a conversion with another ending (`gif.cpp`): it goes through the same restoring and the same picture settings. FFmpeg's own way needs its filters, which are not built in. At most 15 pictures a second: more make it larger and hardly smoother. Its 255 colours are the best for the whole part (median cut, then a few rounds of k-means, in a space where distances are as the eye sees them); between them it mixes with a fixed pattern, so that what does not move stays the same from picture to picture and takes no room.
- **The overview** asks for small pictures (`thumb`): the whole picture before each place, which is quick, or where that is too far off a nearer one (`near`), with the time at which it is really shown (`stamp`). With `restore` a small picture is restored first (`pictures.cpp`): the ones before it are looked at as after a jump, and one short window goes through the network. That takes about half a second each, and nothing where there is no mosaic.
- Parts and GIFs go through the list of conversions, beside a conversion that takes long (`Jobs.take`).

### Whole folders

- `walk` in `app/main/folders.js` lists the videos, `withCopy` finds those that have a copy: a file of the same name with "(restored)" and so on, where this one would go. Of two videos with the same name ("Film.avi", "Film.mkv") one copy is only one.
- **Is there anything pixelated in it?** `search.cpp` looks at 24 pictures from all over the video, then at three of each second. Where the detector sees something, half a second before and after goes through the whole way of restoring: only what would really be restored counts, so a mosaic over a face does not. It ends at the first find. On an M2 Pro a video in Full HD without any goes through at 55 times its speed. A scene shorter than a third of a second can be missed.
- **In the list** every video is a conversion of its own (`jobs.js`), and a `Folder` counts them. The window only gets the numbers, the video at work and what went wrong, because the list is sent several times a second and a folder can have 2,000. All of them are asked for when somebody wants to see them.
- **How long it takes** is worked out from what was done so far, weighed by the number and size of the pictures. The engine tells these numbers (`probe`) while the first video is converted already.
- **It stands still** instead of failing 2,000 times when the disk is full, or the folder is gone, or the engine does not come up. What is to be done is noted in `unfinished`, beside what FlashVSR keeps there.

### Media keys, and hiding

- `mediakeys.js` gives Chromium's media session a title: otherwise the system shows the page's own, which is the video's name. It gets no length either.
- `Q` runs `vanish()` in `app.js`: the page goes blank before anything else, because leaving full screen takes a second. macOS then hides the program; elsewhere the window goes into the bar with the others, where its small picture is blank as well.
- `⌃⌥Q` (elsewhere `Ctrl+Alt+H`) does it from within any program. `main.js` holds that key only while there is a window to hide (`reach`). If the page doesn't answer within half a second, Beryl is hidden without waiting for it. If Beryl fills another desktop, it stays there, blank: leaving full screen would switch to it.

### Picture and sound of one video

`own.js` holds what somebody has set for the video that is open, and keeps what differs from the usual with its entry in the history. The tabs are `panel-picture.js` and `panel-sound.js`. A copy can get the same: `lookOf` and `soundOf` say it in the engine's words.

- **Colours.** `tone.js` turns the five sliders into numbers: red, green and blue each become `gain · x^power + lift`, then each is mixed from all three. The same few numbers go to the shader that draws the player's picture (`render.js`), to an SVG filter where there is no WebGL and in Chrome, and to the engine for copies (`look.cpp`). So they look alike everywhere: against the formula, the player is 0.25 of 255 off on average, a copy 0.3 to 1.2 after it was encoded.
- **Zoom, turning, shape.** `layout()` in `controls.js` works out where the whole picture lies and which part of it is in the window. A copy gets that part (`seen`).
- **Stripes.** In a recording from television or a camcorder every picture holds two halves, its even lines and its odd ones, taken a moment apart. `fields.cpp` makes a whole picture of each half, with the method of FFmpeg's `bwdif`: from the lines above and below, and from the halves before and after. Then it moves as smoothly as it was filmed. This comes before everything else, so restoring, super-resolution and 60 fps get whole pictures too. It is done for files that say so themselves, or for any if somebody wants it; then what can be seen in the pictures decides which half comes first. The video chips' decoders say nothing about halves, so FFmpeg decodes such files.
- **Sound.** `sound-worklet.js` has an equaliser, the clearer voices (what is the same on both sides is mostly speech: it is raised around 2800 Hz, the rest is lowered) and the loudness, with a limiter that looks 5 ms ahead: whatever goes in, nothing comes out above 97 %. `sound.cpp` does the same for copies, line by line; the two differ by less than 0.0000001.
- **Another track, or a delay,** is up to the engine: it makes the stream with that sound (`audio`, `delay`), also for files the browser could play by itself.
- **Faded colours** (`faded.js`). The button takes twelve small pictures from all over the video and looks for the darkest and the brightest there is, leaving out the two thousandths at either end. Curve and lift come from these, the cast from what dark and bright places have in common, and how pale it is from its most colourful places. Then it sets the five sliders. If there is black and white in the video, nothing has faded: a cast alone can be the evening sun, so it is no sign.

## Old videos and small files

Noise, blocks and what tapes do are taken out by the processor, alike on every computer (`clean.cpp`, `tape.cpp`). A network draws fine lines again (`finer.cpp`). `Refresher` puts it all in a row: the flicker of tapes, noise and blocks, fine lines, the colours of tapes. That comes after the restoring, and before super-resolution and 60 fps.

- **Where things move** (`follow.cpp`). Each block of 8 × 8 pixels is looked for in the pictures before and after, from coarse to fine, to an eighth of a pixel.
- **What they agree on is the picture.** Up to three pictures to either side are moved to where they show the same, and mixed. Each counts by how well it fits, in cells of 4 × 4: where something new comes into sight, only the picture itself counts.
- **Small waves.** The mixed picture is taken apart into waves, in squares of 8 × 8 that lie over each other, and those up to 2.6 times as large as what is left of the noise are taken out.
- **How much there is to take.** Noise is what neighbours differ in where they agree best, by brightness: dark places have more. What coarse storing adds can't be measured, but it is known: the file says how coarsely each picture was stored. FFmpeg tells it for H.264, VP9 and the MPEG kinds (`AV_CODEC_EXPORT_DATA_VIDEO_ENC_PARAMS`), only from its own decoders, so these videos don't go through VideoToolbox then.
- **Fine lines.** The network is Real-ESRGAN's small one, which was made for photographs that have been stored coarsely, blurred and saved again. It makes a picture four times as large; here its last step gives the average, so the size stays. Half of what it changes is taken: all of it would wipe out what it does not know. It is too slow for every picture while watching. So it sees every second to twenty-fourth one, as often as the chip can, and what it changed moves along to those in between. That flickers less, too. When restoring, super-resolution or 60 fps are on, their networks need the same chip, and this one leaves them most of it (`kShared` in `finer.cpp`). A large picture is shown to it smaller, because what coarse storing does to such a picture is larger as well.
- **Tapes.** `Evener` brings the brightness of a picture to that of its neighbours, by the same number of them before and after, so that a fade stays a fade. It comes first, because all the rest compares pictures. `Tints` moves the colours to where the brightness explains them best, and gives them back the edges that the brightness still has, never beyond the colours that are there.
- **Two threads.** The flicker and the noise are taken out in one, while the other draws the fine lines and mends the colours of the picture before (`Beside`), each with processor cores of its own (`OwnHands`). When the noise takes too long while watching, fewer neighbours are asked, and the squares lie over each other less.
- **10 bits.** A clean sky has more steps than 8 bits can hold. So copies with HEVC and ProRes get 10. Elsewhere a fixed pattern is added before rounding (`kGrain`), which is too fine to be seen.
- **What is pixelated stays so.** Squares are no noise, and the network takes them for a drawing with sharp edges. `tests/clean.py` holds it to that, with everything switched on: what is behind them stays as hidden as before.
- **When a computer is too slow:** `keepsUp` says beforehand whether a video of that size can be cleaned while it plays (`can.clean` in what `probe` says). If the chip can't draw fine lines fast enough, or gets the network wrong, more of the blocks is taken out instead, and the tab says so (`streamWithout`).

## Photos and other pictures

`engine/src/photo.cpp`, and `photos.js` in `app/ui`. The networks are those for videos: to them a picture is a video that stands still.

- **It keeps all of its colours.** Networks for videos take brightness, and colours at half the size. A photo that is turned into that and back is not the same any more. So it stays in memory as red, green and blue with 16 bits each, and only the difference between what a network was given and what it made of it goes in. Where there is no difference, every pixel stays as it was.
- **Restoring.** The detector looks at it once, at no more than 1920 pixels along a side: it sees no more than that, and fine lines would turn into patterns. The tracker then gets it five times in a row, with the rule about faces that all videos have, and the network for restoring makes the third of these five.
- **Larger:** in blocks of 1280×720, each with 16 pixels of what lies around it, so that no chip is busy with one for too long. The network draws the brightness, the colours are enlarged along a curve. At most 100 megapixels come out, so a photo with twelve gets twice as wide and high, not four times.
- **Noise** in a video is what neighbouring pictures don't agree on. A single picture has no neighbours. `Cleaner::alone` takes the quietest of its squares of 8×8 instead: what is left in them is noise. They also say how much of it is in long waves and how much in short ones, because a camera smooths what it saves. Without that, too little of the noise of real cameras went.
- **Blocks.** A JPEG says at its beginning in what steps each wave was stored. Up to 0.4 of a step is taken for an error; more takes fine lines along.
- **What is in the file besides** is read and put back: the colour profile, what can be seen through, and the camera's notes, but for which way it was held (the picture is upright now) and the small preview of the old one. FFmpeg writes no notes into a JPEG, so `writePhoto` puts them in.
- **PNG** is packed on all processors at once: rows in pieces, each knowing the end of the one before it, so that they join to one stream.

On an M2 Pro a photo with 12 megapixels becomes one with 49 in 1.8 seconds as a JPEG, and in 3.9 as a PNG. In `tests/photos.py`, made smaller first and then enlarged again, twice as large is 45.6 dB from the original (44.8 without a network) and four times 35.5 (35.0). With more fine detail in it the gain is larger: 40.7 (39.1) and 32.9 (31.4). Restored areas come 1.4 dB closer on average, noise goes from 28.2 to 35.6 dB.

## FlashVSR

`beryl-redraw` draws the pictures of a video again, larger and with their details. The network is [FlashVSR+](https://github.com/OpenImagingLab/FlashVSR_Plus) in its Turbo version ([paper](https://arxiv.org/abs/2610.17552)): a model for making video, with 1.3 billion weights, that was taught to enlarge in a single step. Its authors' program needs PyTorch and a large graphics card, and what there is for Macs needs macOS 26. So it is written anew here, in C++ on [MLX](https://github.com/ml-explore/mlx).

**The network** (`redraw/net.h`)

- **16 pictures at a time,** 13 the first time. They come in enlarged to the finished size, filled up to multiples of 128. What the network saw before goes on to count, up to 12 pictures back.
- **Words in windows.** 8 × 8 words, two of time deep, are a window, and look only at the windows around them. MLX's own attention would work out all of them and throw most away. `redraw/windows.h` is a kernel for Metal that does only those that count.
- **8 bits.** The weights take 1.9 GB instead of 3.5, for a twelfth more time, and the result is as close to the original program's as with 16. They stay in their file, which the chip reads where it lies, so macOS can put away what is not in use.
- **Worked out beforehand:** the prompt, the time step, and the enlarging in the decoder, which is part of the convolution after it. That halved the decoder's time.
- **In bands.** The decoder makes the picture in strips, so that Full HD fits into 16 GB.
- **The original's colours.** From the network come the details; how bright and in which colour a place is on the whole comes from the video (`finish` in `redraw.cpp`).

**Around it** (`redrawer.cpp`, `exporter.cpp`, `pieces.cpp`)

- **A program of its own,** because it needs some gigabytes, which are free again the moment it ends. If it goes down, the engine does not.
- **Order:** first what is restored, then FlashVSR, then 60 fps.
- **What stays pixelated** (`stays.cpp`). A network that draws a picture again also draws something in place of a mosaic. That must not happen where Beryl leaves one on purpose: over a face, and everywhere when Restore is off. So the tracker also follows the ones that are not restored (`Tracker::leave`), and says where they are from a quarter of a second before the detector sees one until a quarter of a second after it last did. Their pixels are kept, and laid into the finished picture with a soft edge.
- **Pieces.** Every 48 finished pictures are encoded on their own and put into a folder. After a pause, a crash or a restart it goes on after the last piece: the network sees the 32 pictures before it once more, so nothing shows where it was cut off. The key of a piece says what it was made of; if the video or a setting has changed, it is of no use. In the end the pieces and the sound are put into one file.
- **It rests** (`SIGUSR1`, `SIGUSR2`) while something else needs the graphics chip: as soon as less than 8 seconds are ready in the player, until there are 12 (`app.js`), and while a video in Chrome is improved. A sample or a single picture does not rest, because somebody waits for it.

**In the app** (`app/main/redraw.js`, `jobs.js`, `app/ui/redraw.js`)

- **How long it takes** depends only on how many pieces of 128 × 128 pixels a finished picture has; in a larger one each takes a little longer (`effortOf`). The engine says how long 16 pictures took, and the app keeps the seconds for one piece (`pace`). Until then it goes by the number of graphics cores.
- **What is not finished** lies in `unfinished` in the folder with the settings, each conversion with a note of what is to be done. They go on when Beryl opens.
- **One at a time.** There is memory for one. While somebody tries two seconds or draws a picture, conversions wait (`Jobs.hold`).
- **The model** is fetched when it is first needed, like those for subtitles (`models.js`).

## Subtitles

The engine reads them all with FFmpeg (`subtitles.cpp`), because a browser knows only one kind. One command starts one reader; it begins at the playhead, goes on to the end and then fetches what came before, so that there is something to show at once also in a file of many gigabytes. The page asks for a track only when it is wanted.

| Kind | What the engine sends | Who shows it |
|---|---|---|
| Text (SRT, WebVTT, SAMI, MicroDVD, MP4) | Lines, in the form FFmpeg makes of all of them: `ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text` | `subtitles.js`, as ordinary text in the page |
| Styled (ASS, SSA) | The same, and the styles from the head of the file | `ass-worker.js`: libass in a worker, on a canvas of its own over the picture |
| Pictures (Blu-ray, DVD, television) | PNG with its place and time | `subtitles.js`, as pictures |

- **When.** `tick()` asks which lines belong to the picture on screen (`player.shown`), not to the sound's clock. So subtitles wait when the picture waits, and are right after a jump and in single steps.
- **Which.** `#pick` in `subtitles.js`: what was chosen for this video before; else what the last choice says; else a file with the video's name, or the person's language when the sound is in another one.
- **Names.** `language.js` reads languages out of codes and file names. The engine tells the language of a file without one from its words (macOS's NaturalLanguage), and finds out old encodings.
- **Fonts.** libass gets the fonts in the video first. It says which others it needs, and the engine finds their files on this computer (Core Text). For letters no font has, it gets Arial Unicode.
- **Pictures lie on a canvas** in the shape the film had on the disc. A copy is often cropped, so they are placed from its middle, and pushed up when they would lie outside the window.

`panel.js` has the panel and the things its tabs are made of; each tab is a file of its own (`panel-subtitles.js`, and `panel-making.js` for the part where subtitles are made).

## Videos on a TV

A TV gets a video of its own, which is made while it plays, with stereo sound, in pieces of two seconds, with a list of them (HLS). An Apple TV plays that as well as a Chromecast, so there is one way for both. `main/tv.js` holds it all together, and `ui/tv.js` is the remote. Meanwhile the player in the window plays nothing: it asks the remote for what it would have asked its `<video>`.

**The pieces** (`tv.cpp`, `main/hls.js`)

- What is switched on is done in the same way as for a copy: restore, enlarge, smooth, then the settings for picture and sound. What stays pixelated in the player stays so on a TV.
- There are up to three ways to make them (`waysFor` in `tv.cpp`), and only the one that the TV asks for is made:

  | | | Offered |
  |---|---|---|
  | `high` | The light of HDR as it is, up to 4K. HEVC with 10 bits | for HDR |
  | `large` | Ordinary colours, up to 4K. HEVC | when that is more than Full HD |
  | `plain` | Ordinary colours (`light.cpp`), up to Full HD. H.264 | always: every TV can play it |

- **The TV chooses,** because only its player knows what it can show. The best way comes first in the list, and all claim to need the same data rate. So the player has no reason to begin with a lesser one, and none to change. A TV that has taken more than it can show gets `plain`, and Beryl remembers that until it is quit.
- **When something is too slow** for the better picture: after three seconds of waiting in the middle of playing, or the second wait within a minute and a half, the TV gets `plain`. If the engine makes the pieces hardly faster than they are played (`streamPace`), it makes them smaller first.
- The list of all pieces is there before the first one is made; it follows from the length of the video. So each has to begin exactly at its time, with a whole picture, no matter where the engine has started. If no picture is due at that moment, the one before it is sent once more.
- They are made as the TV asks for them, and five more. A Chromecast begins to play when it has five or six. After a jump the engine begins anew at that place. What is finished is kept, up to 240 MB.

**The server** (`main/hls.js`) runs only while a TV shows something, listens only at this computer's address in the network the TV is in (never at that of a VPN), and answers only computers in the same network that know the word in its address: 32 random letters, new each time. It is not encrypted, because no TV would trust a certificate of ours.

**Chromecast** (`main/chromecast.js`). Beryl looks for them from the moment the list is opened until it is closed (mDNS). Then it speaks to the one that was chosen: a connection with TLS, and small messages that open Google's own player there, tell it where the list of pieces is, and are its remote. An older one that can't show 60 pictures a second in Full HD says no, and gets 30.

**AirPlay** (`engine/src/airplay`, `main/airplay.js`) needs Apple's player and Apple's button for the list, so there is a small library with both. The player is silent and shows nothing on the Mac. macOS doesn't say which TV was chosen, only that one was.

**Subtitles** go along as text, in pieces of ten seconds. The page has them (`part` in `subtitles.js`), and is asked for a piece when the TV wants it. Some lines may still have to be read, or to be made. A Chromecast plays on while it waits for a piece, so it waits for up to 22 seconds. Apple's player does not start without the first piece, so there it is less than a second. When lines turn up that the TV does not have, it is made to fetch them again (`renew`), if possible while there is nothing to read.

**Who knows where it is.** The TV does, and the window shows what the TV says. Only for two and a half seconds after a click the click counts more, or the knob would jump back until the TV has heard of it. Every video has a number, which comes back with all that is said about it. So nothing is taken for the next video that was meant for the last one.

**What the checks use.** There is no TV in them. `tests/tv/receiver.mjs` is a Chromecast made of Electron: it speaks the same language as a real one and shows Google's own page, the one a Chromecast loads. For AirPlay, `tests/tv/airplay.cjs` stands in for the library and fetches what a TV would.

## A phone as the remote

`main/phone.js` gives out a small page (`app/phone`) in the home network. So the phone needs nothing but its browser. `ui/phone.js` tells the page what there is to see, and does what is tapped there.

**The code** (`ui/qr.js`) is an address: where the page is, and after a `#` a number and a key for this phone. Browsers never send what comes after the `#`, so the key only gets onto the phone. A code is good for one phone, and only while it is on the screen. The page keeps the key, and so does the address on the home screen. That is why the page has no manifest: with one, the phone would put another address there.

**It is locked** (`phone/lock.js`). A page from the home network comes without https, because no certificate is valid for such an address, and without https browsers don't let a page use their own encryption. So there are 40 lines of ours, for ChaCha20-Poly1305 as in RFC 8439; the checks compare them with OpenSSL's. Both sides add something new to the key for each visit, and every message has a number that is used once. So nothing that somebody has recorded can be played back. What remains: somebody who can change what is sent within your own network could give the phone another page.

**What is said.** Beryl sends events (`/hear`), the phone sends one small request after the other (`/say`), and of what changes while a finger drags only the newest. The page is told what has changed, and of the time only when it doesn't go on as expected. A video is a number there and never a path.

**When it listens.** Only while a phone is known or a code is on the screen, at port 47110 (or the next that is free, which it keeps then), and it answers only devices in the home network. The first address is the computer's number in the network, which may be another one tomorrow. So the page looks whether the phone also finds the computer by its name (`….local`), and moves there if it does.

**When the phone was asleep,** its browser has ended the visit. The page notices when somebody looks at it again, and begins a new one at once. What was tapped meanwhile is said then, unless it is older than six seconds.

## Making subtitles

| File | What it does |
|---|---|
| `engine/src/speech/listen.cpp` | Reads the sound with FFmpeg, finds out where somebody speaks (Silero VAD, on the processor), and has Whisper write it down (whisper.cpp, on the graphics chip). Out come words with their times |
| `app/main/lines.js` | Makes sentences of the words, and lines that can be read in the time there is |
| `engine/src/speech/translate.cpp` | Runs the translation model (llama.cpp, on the graphics chip), up to four answers at a time |
| `app/main/speech.js` | Starts both, gives them their work, keeps what they made, and tells the page |
| `app/main/models.js` | Downloads the models at first use and checks them |
| `app/ui/subtitles.js` | Shows what was made like any other subtitles, while it is still being made |

- **Two programs, not one.** whisper.cpp and llama.cpp each bring a version of ggml of their own, which do not go together in one program (nor in one folder: `engine/dist/listen` and `engine/dist/translate`). It also means that their memory is free again when they end, and that a crash in them never reaches the player.
- **Where the person is comes first.** Both begin at the playhead, go on to the end, and then do what comes before. After a jump they go on from there.
- **The cuts.** The speech model reads up to 30 seconds at a time, and takes as long for one second as for 30. So pieces are as long as possible, end in a pause, and begin a little before somebody speaks. The voice model misses what is said in loud noise; the speech model gets everything to hear, and where the voice model hears nobody it is believed only if it is sure of its words and does not repeat itself. Otherwise it makes some up in music and silence.
- **What is left out** (`unwanted` in `lines.js`): lines that are nothing but sighs, laughter or "um", and sentences speech models have learned from the internet and put where nobody speaks, like "Thanks for watching". Subtitles that come from a file are never touched.
- **Times of the words** come from the speech model's own attention (`dtw`). With only its times for whole lines, subtitles were up to a second and a half early.
- **The language** is found from the first pieces, until it is sure. If it turns out to be another one, everything begins again. A single piece in another language is written down in that language.
- **Translating.** One sentence at a time, together with the three before it and their translations, as if they had been asked for in one conversation. Without them the model often gets wrong who "he" or "it" is. Up to four scenes are translated side by side.
- **Sharing the graphics chip.** The page tells how many seconds ahead the picture is ready. With less than four, both programs wait; with more than thirty they work without a break; in between they rest after each piece.
- **What was made is kept** in `made` in the folder with the settings, one file for each video. The name is worked out from the video's size and its first and last 64 KB, so it is found again after the video was moved or renamed. It is not kept when the history is switched off, and is deleted with it.

- **As a file.** `text` in `speech.js` writes what was made as SRT, and `saveMade` in `main.js` puts it next to the video. It asks for a place only when the name is taken by something else or the folder can not be written.

## Videos from websites

| File in `app/main` | What it does |
|---|---|
| `program.js` | Fetches yt-dlp, checks it, keeps it up to date and starts it |
| `look.js` | Asks it what there is at an address; keeps the last answers; says in plain words what went wrong |
| `formats.js` | Makes one quality for each size of the dozens of versions a website offers |
| `web.js` | Lets the engine read a video while it is being fetched |
| `downloads.js` | Downloads: yt-dlp fetches picture and sound, the engine puts them into one file, or takes only the sound out |
| `online.js` | All of it together, for the window (`links.js` in `app/ui`) and for Chrome |

- **Only what its makers signed is started.** Each version of yt-dlp comes with a list of SHA-256 sums and an OpenPGP signature for it. `program.js` checks the signature with the key it carries, in 5 lines of Node's own cryptography, and the sum of what it downloaded. A new version is tried once ("--version") before it takes the place of the old one.
- **Up to date by itself.** It looks for a new version once a day. When a website does not work, it looks at once, also among the daily builds, and tries again. Most breakages are repaired there within days.
- **YouTube's JavaScript.** YouTube gives out its videos only to those who can work something out with its own code, a new one every few days. yt-dlp needs a program for that. `beryl-script` runs it in macOS's own JavaScript engine, after giving up the network, the person's files and starting programs. It answers like QuickJS, which yt-dlp knows how to ask. The whole look-up takes as long as with Node (3 seconds), and half as long as with the real QuickJS. Electron itself could do it as Node, but only with a switch that lets any program on the computer use this app's permissions; `package.sh` turns that off.
- **Which version.** For each size the one that plays everywhere (H.264 before HEVC, VP9 and AV1), with 60 pictures a second before 30, ordinary colours before HDR, and the sound in the video's own language.
- **Whole lists.** yt-dlp names the videos of a list without looking at each (`--flat-playlist`, up to 500). `Look.all` gives them out as things that can be looked up later, and `downloads.js` does so only when it is their turn: addresses run out, and a website that is asked 500 things at once shuts the door.
- **Only the sound.** `soundOf` chooses the website's own sound file, or a small video where there is none. The engine takes the sound out of it (`join` with `sound`): AAC and MP3 as they are, all else is made into AAC, because players for sound know little else.
- **Watching is reading a file.** `web.js` is a small server on 127.0.0.1 whose addresses carry a secret; the engine reads from it with FFmpeg as if it were a file. What it asks for is fetched in pieces of 2 MB, up to six at a time, 20 seconds in advance, and stays on disk until the video is closed. So nothing is loaded twice, however many read it: the player, the look ahead for what has to be restored, the original for comparing, the previews on the time bar, the program that listens. Picture and sound that are apart on the website (nearly always, from 720p on) are read side by side.
- **Lists of small files** (HLS, and DASH as yt-dlp unpacks it) are rewritten so that each piece has an address of this server. Encrypted HLS is left to FFmpeg, with the key fetched the same way. Copy-protected video (DRM) is refused.
- **Addresses run out** after some hours on many websites. When one is refused, the video is looked up again and goes on with the new ones. When that does not help, the picture says so and offers "Try Again"; what was fetched can still be watched.
- **Requests look like a browser's,** from a session of their own that is in memory only. Electron allows a `Referer` only in `onBeforeSendHeaders`; that is what the private `X-Beryl` header is for, which never leaves the computer.

## Videos in Chrome

A page's video is not a file the app could open. The extension hands over the same encoded data the browser gets, and the app makes finished video from it.

| File | What it does |
|---|---|
| `worker.js` | Knows whether the app is there and switched on. Only then do the scripts run in pages |
| `hook.js` | Runs in the page itself, before the page's own scripts. Players on websites hand the browser their video in pieces (Media Source Extensions); this passes on a copy of each and keeps it until the app has it. It also points out videos that can not be seen from outside: in web components, in frames written by a script, or playing before the page puts them in their place |
| `page.js` | Runs beside the page: finds the video being watched and lays a frame exactly over it, at the same height in the stack, so that the page's controls stay on top. When a page throws the frames of the extension away, it puts them back |
| `up.html` | An invisible frame. Carries the pieces to the app; for a plain video file it fetches the parts the app asks for |
| `screen.html` | The frame over the video. Plays what the app sends back |
| `popup.html` | The window under the button in Chrome's bar |
| `picture.js`, `look.js` | "Picture settings": the part of that window, and what it puts into the page |
| `video.js`, `offer.js`, `button.js` | For downloading, and for opening in the app: which video a page has and which streams it has loaded; what can be done with it, and how far that is; the button on the video |

- **The page's video goes on playing below**, with its sound. The frame can only be seen while it has the right picture. So the worst that can happen is that one sees the video as it is.
- **In step.** `screen.js` compares its clock with the page's ten times a second. It makes up small differences by playing a little faster or slower, and jumps when they are large.
- **Ahead.** The app begins as far in front of a playing video as it takes to have the first picture ready, which it measures (1.5 seconds before it knows). The faster the work goes, the less has to be ready before the picture is shown: a third of a second to 0.8 seconds. Each time it falls behind it takes a longer run-up, up to 14 seconds. If that does not help, it leaves the video alone for half a minute and tries again.
- **After a jump** back it starts anew at once instead of waiting for the video to reach the place where the last start was.
- **Slow websites.** Many give a video file hardly faster than it plays, to each request. So a plain file is asked for in three pieces at a time, each about a second's worth (256 KB to 1.5 MB), and every piece is handed on as it comes in. From a fast website it comes in pieces of 6 MB, one after the other.
- **The link** is a WebSocket on 127.0.0.1 (port 47815, or one of the next two), which other computers can not reach. The app answers only this extension: the browser itself says who is asking, and a page can not pretend to be it. Every message is `u32 length of the JSON | JSON | bytes`.
- **The frames** are reached by the page around them, so every greeting carries a token that the extension's own script made and that works once.
- **The engine for web video is a second process, locked in** (`lock.mm`): before it reads anything it gives up the network, the person's files and starting programs. Video from any website goes into a decoder there, and a file made to break one gets nowhere. It starts with the first video and stops five minutes after the last page with a video is gone.
- **One video at a time:** one that plays goes before one that is paused, one with sound before a silent one, a large one before a small one. Another one takes over when it is clearly ahead in this.
- **Downloading.** `video.js` tells the app the address of the page, of the frame, what the video says it plays, and the lists of streams it has loaded (`.m3u8`, `.mpd`, from the browser's own record of what a page fetched). `onPage` in `online.js` goes through them: what yt-dlp knows about the website first, then the streams, then a guess at the page, and takes only what is as long as the video on the page. The button lies in a closed shadow root and reacts only to real clicks, so a page can not press it.
- **Picture settings.** Chrome does all of it with styles on the page's own video: an SVG filter for the colours, `object-view-box` for the part that is seen, `rotate` and `scale`, which also hold in full screen. So it needs no app. `look.js` writes them again when the page has overwritten them, and puts back what was there before when they are reset or the page shows another video. `page.js` gives the frame with the improved picture the same place, and `screen.html` the same colours.
- **Open in Beryl.** The video is looked up in the same way. Then the page's video is paused, and the app opens what was found from the same second on (`watch` in `offer.js`, and in `link.js`), but only if both are equally long: else it was an advertisement that was playing. From a private window it comes with `unkept`: no history, no picture, no place in the playlist.
- **The sign-in** (`signIn` in `worker.js`) is read only after such a click, and only when a try without it failed for a reason a sign-in could change. It holds the cookies Chrome itself would send from that page, goes to yt-dlp in a file that is deleted as soon as it has been read, and is forgotten after 15 minutes.
- **New versions.** The app copies the extension into its own folder in the library at each start. The extension notices another version number and loads itself again.

## The command `beryl`

`app/main/begin.js` is the first file that runs. When words follow the program's name that are a command, it loads `command.js` instead of the window; `words.js` reads what was typed and has all the help texts.

- **It is the same program,** with the same parts: `jobs.js` for converting and pictures, `online.js` for downloads, and an engine of its own. So whatever the window learns, the command can do as well.
- **What a terminal starts** is a small script in the app (`app/assets/terminal/beryl`), which finds the app it lies in, also through links. On Windows it is a program: [why](windows-and-linux.md#the-command).
- **Its folder.** Every command has one of its own for what is not finished, and a note in `commands`, in the folder with the settings, that it is at work (`atwork.js`). The app looks there before it puts a new version in its place. What a command that was killed has left there goes with the next one.
- **`Ctrl+C`** reaches everything that runs in a terminal at once. The engine and yt-dlp get a session of their own (`apart`), so that the command can tell them to end and take away what is half finished. `Ctrl+Z` lets the engine rest first.
- **macOS takes a command for the app.** Whoever opens Beryl while one is at work would only wake that up, and see nothing. So the command opens the app beside it (`alone()` in `command.js`).
- **Settings and history of the window are not touched,** and it asks the network for nothing but the video, yt-dlp and FlashVSR's model.
- **It takes its folder away at the very end.** But once Electron itself has fetched something, as it does for yt-dlp and FlashVSR's model, it writes files into that folder while it closes. So such a command ends at once (`end()`).

## New versions

`app/main/updates.js` looks for them, fetches them and has them put in place; `app/ui/updates.js` says so in the window. Each release has a small file, `beryl.json`, written by `app/list.mjs`: the version, what is new, and every file with its size and SHA-256. The app reads the one of the newest release a minute after it was opened, and then every four hours.

**Fetching.** The file for this computer goes into `updates/<version>` in the folder with the settings. When it breaks off, it goes on where it was (`fetched.js`, which the speech models use too). Size and SHA-256 have to be right. A Mac app is unpacked, and has to meet the signature requirement of the one that runs: the same bundle identifier and the same Apple Developer team. An app that nobody has signed, because you built it yourself, takes any that is in the list.

**Putting it in place** depends on how Beryl came to be there (`placed()`):

| | |
|---|---|
| Mac app, AppImage | `put.sh`, a small script that the app starts before it ends. It waits until Beryl is gone, checks the new one once more, moves it beside the old one, and then swaps their names, so there is always a whole app or none for a blink. It opens the new version and waits up to three minutes until that says it is up: the window has loaded and the engine too (`up()` in `main.js`). Then it deletes the old one. Otherwise it ends the new version, brings the old one back and notes why |
| Windows | The new version's installer, without questions. It waits for Beryl to end by itself |
| .deb | `pkexec` asks for the password; then a copy that only the administrator can change is checked and installed with `apt-get`, while Beryl is open. It restarts afterwards |
| Any other copy | The app says why it can't, and has a button for the releases page |

**When:**

- When you quit. Nobody waits for the new version then, so `put.sh` opens it hidden, only to see that it comes up, and it closes itself again (`--try`). If you open it in that moment, it stays.
- With "Restart Now". The video from before opens again.
- When nobody has touched the computer for five minutes, no video is open and nothing is at work. This is for those who never quit Beryl because of "Videos in Chrome". It comes back without taking the place of what is in front.
- Not while the computer is being shut down, and not again by itself with a version that has failed before.

An AppImage is a file that stays open as long as something holds on to it. So the script is started through `lada-engine alone`, which closes everything it was given.

`BERYL_UPDATES=http://127.0.0.1:PORT` makes the app look at a server on this computer, `BERYL_PATIENCE` is the number of seconds for coming up. `tests/update.mjs` uses both.

## The tour

`app/ui/tour.js` shows people around the first time the app is opened, and again when they ask for it. A ring and a card go from one part of the real window to the next. The list `stops` at its top says for each where the ring goes, what the card says, and what has to be done for it and undone afterwards. Something new in the app gets a line there.

- **Nothing in it is a picture.** The buttons work while they are explained. The film is a real one, with a part pixelated in it (`app/assets/tour`, drawn by `tests/tour.py`), and the engine restores it on the spot. Its subtitles are two files next to it.
- **It leaves nothing behind.** The switches and the choice of subtitles are put back at the end, and the film does not get into the list of recent videos. Opening something, Esc and most commands of the menu end it.
- Where pictures can not be improved, the card says why, and the stop for comparing is left out.

## The protocol

In: one JSON object per line. Out: messages of `u32 length | u8 kind | payload`, little-endian.

| Command | Fields | |
|---|---|---|
| `probe` | `path`, `watch`, `width`, `height` | what is in a file, and whether super-resolution and 60 fps would change it on a screen of that size, and whether it can be cleaned while it plays (`can`) |
| `watch`, `unwatch` | `path`, `time`, `ahead`, `reach`, `reserve`, `gen`, `fields` | restore from `time` on, always `ahead` seconds in front of the playhead, and up to `reach` seconds until `reserve` patches are ready |
| `playhead` | `time`, `place` | where the player is |
| `stream`, `streamStop` | `path`, `time`, `stream`, `place` | the file as an MP4 stream the browser can play. There is one stream for each `place`: the player (empty), the original next to it (`beside`), a page (`web:…`) |
| | `finished`, `restore`, `upscale`, `smooth`, `width`, `height`, `ahead`, `reach`, `reserve`, `sound`, `exact` | finished video. `exact`: begin with the first picture after `time`, not with the one on screen then |
| | `clean` | what to do about an old video: `noise` and `blocks` (0 to 2, where 1 takes away as much as there is), `fine` (draw fine lines), `tape`. For `convert` and `tv` it is part of `look` |
| | `hevc` | whether the player can play HEVC. If not, everything it gets is H.264 |
| | `fields`, `audio`, `delay` | what to do with pictures that hold two halves: `off`, `auto` (where the file says so) or `on`; which sound; how many seconds later it comes |
| `tv` | `stream`, `path`, `zero`, `length`, `pieces`, `first`, `width`, `height`, `most`, and what is to be done as for `convert` | video for a TV, in pieces of two seconds, from number `first` on. `zero`: the time of the first picture; `most`: pictures a second at most |
| `tvWant`, `tvStop` | `piece` | where the TV is: so many more are made after it |
| `feed` | `source`, `op`, `offset`, `from`, `to`, `size`, `until`, `at`, `bytes` | video from a browser, for the path `feed:SOURCE`. `append`, `restart`, `remove`, `end`: pieces from a page's player; `file`, `data`: a file on the web; `drop`: forget it. `bytes` bytes follow the line |
| `thumb` | `path`, `time`, `width`, `near`, `stamp`, `restore`, `fields` | a preview picture. `near`: how many seconds beside `time` it may be, when that is quicker; `stamp`: 8 bytes before it say at which time it is shown; `restore`: with its mosaics restored |
| `subtitles`, `subtitlesStop` | `track`, `path`, `own`, `index`, `from`, `fps` | read subtitles: stream `index` of a video, or (`own`) a file of their own. `track` is a number the app makes up |
| `attachment` | `path`, `index` | a file inside a video, such as a font |
| `fonts` | `name` | the files of a font on this computer |
| `join`, `joinStop` | `job`, `inputs`, `output`, `title`, `sound` | put the streams of several files into one, unchanged. `sound`: only the best sound of the first one; the answer says which ending `output` got |
| `convert` | `job`, `input`, `output`, `codec`, `quality`, `start`, `end`, `parts`, `only`, `restore`, `upscale`, `smooth`, `fields`, `look`, `sound`, `size` | `look` and `sound`: what somebody has set for this video (`look.h`, `sound.h`). An `output` that ends in `.gif` becomes a GIF, its longer side `size`. `parts`: instead of `start` and `end`, `[[from, to], …]`, which become one video. `only`: look through the video first, and make no copy when nothing would be restored (`looking` in `progress`, `nothing` in `converted`) |
| | `times` | for a picture that is no video, together with `upscale`: 2 or 4 times as wide and high. `output` ends in `.png` or `.jpg` then |
| | `redraw` | with FlashVSR: `model`, `folder` (for the pieces), `longer` and `shorter` (how long the sides can be; 0 for as they are), `pace` (how many seconds are expected for 16 pictures). `compare`: a sample of two seconds, twice as high, above as super-resolution makes it. An `output` that ends in `.png` is one picture |
| `rest` | `on` | FlashVSR lets others have the graphics chip |
| `cut`, `cutStop` | `job`, `input`, `output`, `start`, `end`, `parts` | a part of a video as it is, or several as one. Works before the models are loaded |
| `cutEarly` | `input`, `output`, `parts` | how many seconds before its mark each part would begin in such a file |
| `pause`, `resume`, `cancel` | `job` | |
| `settings` | `detector` | `fast` or `accurate` |
| `warm` | `upscale`, `smooth` | get what these two need ready, so that the first video starts sooner |
| `stop`, `quit` | | |

| Kind | Payload |
|---|---|
| `J` | JSON: answers (with the command's `id`) and events (`loading`, `ready`, `restored`, `streamInfo`, `streamEnd`, `streamFailed`, `streamWithout`, `want`, `better`, `progress`, `converted`, `subtitleHead`, `subtitleLines`, `subtitleEnd`…) |
| `P` | a patch: 48-byte head (`gen`, `scene`, `time`, `pts`, `x`, `y`, `w`, `h`, sizes), 8-bit 4:2:0 picture of 256×256, mask of 128×128 |
| `S` | a subtitle that is a picture: 48-byte head (`track`, 0, `from`, `to`, the canvas's width and height, `x`, `y`, `w`, `h`), PNG |
| `T` | `u32` id, the bytes asked for (JPEG, font) |
| `M` | `u32` stream number, a piece of MP4 |
| `H` | `u32` stream number, `i32` number of the piece, the piece as MP4. Number -1 is what comes before all of them |

`ready` comes once, when the models are loaded. If it says `without`, that is the reason why this computer can not restore, enlarge or smooth pictures; everything else works then. `withoutRedraw` says the same of FlashVSR, and `cores` how many the graphics chip has, if that is known. The engine ends with code 3 when trying again would not help, and its last line says why.

## Measurements

MacBook Pro, M2 Pro, 16 GB, macOS 15.7, December 2026. The clips are 1080p with a synthetic mosaic in every picture (`tests/clips.py`).

| | One mosaic, 30/s | One mosaic, 60/s | Three mosaics, 30/s |
|---|---|---|---|
| Restoring (`lada-engine bench`) | 3.9× real time | 2.1× | 1.5× |
| Patches a second | 118 | 126 | 135 |
| In the app, after a jump: restored picture there | 0.25 s | 0.29 s | 0.42 s |
| In the app, after a jump: playing on | 0.40 s | 0.72 s | 1.03 s |

| | |
|---|---|
| Searching video without mosaics | 28× real time |
| Converting | about 120 pictures a second with one mosaic, 42 with three |
| Memory of the engine at its peak | 0.9 GB playing three mosaics, 1.1 to 1.2 GB converting |
| Lada with PyTorch on the same computer | 49 pictures a second on the graphics chip with one mosaic, 1.7 on the processor |
| Closeness to the true picture inside the mosaic | 18.0 dB pixelated, 21.6 dB restored |
| Closeness to the source everywhere else | 41.6 dB at "Balanced", 45.1 dB at "Best" |

The split network gives the same pictures as the original one to within 68.6 dB, far below what can be seen.

**Finished video,** as fast as it can be made (`lada-engine bench CLIP --finish restore,upscale,smooth`), to 3024×1700 and 60 pictures a second:

| | |
|---|---|
| All three, 1080p, 30 pictures a second, one mosaic | 1.5× real time; 1.2 to 1.3× while the player runs |
| The same with 23.976 pictures a second | 1.6× |
| All three, 720p, 30 pictures a second, one mosaic | 1.7× |
| All three, 1080p, 30 pictures a second, three mosaics | 1.0× |
| Restoring and super-resolution, one mosaic | 1.6× |
| Super-resolution and 60 fps | 2.1× |
| Super-resolution | 2.8× |
| In the app: after a switch is changed, playing on | 1.3 s the first time, then 0.5 to 1.0 s |
| In Chrome: all three, one mosaic | about 1.35×; in step to within 6 ms on average, 20 ms at worst |
| In Chrome: improved picture after the page opens | 1 to 3 s with most of the 20 ways of embedding a video that were tried, 6.4 s with the slowest |
| In Chrome: after a jump | at once where it was made already, else 0.7 to 2.5 s |
| Converting to 4K with 60 pictures a second, all three | 10 s of video in 8.4 s |
| Converting 19 s of 1080p with nothing switched on | 3.4 s; with other colours 5.3 s; turned 3.3 s |
| Taking the stripes out of a 1080i picture | 1.1 ms |

**Making subtitles.** "Tears of Steel", a film of 12 minutes in English with loud music and noise, and its first 3 minutes 20 seconds with the same dialogue spoken by the system's voices in Spanish, Greek and Japanese:

| | |
|---|---|
| Listening only | 12 min 14 s in 50 s: 15× real time |
| Listening and translating (Japanese into English) | the first line after 6 s, all 3 min 20 s after 13.5 s: 15× |
| Listening and translating (English into Greek) while the film plays with all three switched on | 7 to 10×; the picture never waited |
| Translating 76 subtitles that exist | 14.5 s |
| Memory | 0.7 GB listening and 0.25 GB translating; the translation model's file (1.3 GB) comes on top, but the system can let go of it |
| Beginnings of lines, where they are known exactly | 0.03 to 0.3 s off |
| Words that differ from the official English subtitles of the whole film | 22 to 25 %, depending on where the cuts happen to fall. Some of that is only another spelling, or was said but is not in the official ones; most of the rest is shouted or whispered in loud scenes |

**Videos from websites,** over a line that gave 70 to 120 Mbit a second:

| | |
|---|---|
| Fetching yt-dlp the first time, until it is ready | about 10 s |
| Looking up a video on YouTube | 3 to 4 s |
| From "Play" to the first picture, 1080p with 60 pictures a second | 0.7 s |
| A jump to a place that was not loaded yet | 0.7 s |
| All three switches on such a video, to 3024×1702 at 60 pictures a second | on after 2 s, no picture missed, no wait |
| In Chrome: from pressing the button to the list of qualities | 1 s on a page with a plain stream, 4 s on YouTube |

**FlashVSR,** alone on the graphics chip. "Tears of Steel", made a quarter as wide and high and enlarged again:

| | 896 × 512 | 1280 × 720 | 1920 × 800 | 1920 × 1080 |
|---|---|---|---|---|
| 16 pictures | 10.6 s | 23.5 s | 46 s | 58 to 70 s |
| A minute of video, 24 pictures a second | 16 min | 35 min | 1 h 10 min | 1 h 35 min |
| Memory at its peak | 4.0 GB | 6.1 GB | 8.2 GB | 10.0 GB |

Next to what its authors' program gives for the same pictures: 58.8 dB for the first 16, and 46.4 dB for the next, which build on them. Where a mosaic stays, the finished picture is 1 to 2 of 255 away from what it was, which is the encoding (`tests/stays.py`).

**Old videos and small files.** Four short films whose originals are known, made worse on purpose: how near they are to the original before and after, in dB for the brightness and the colours, and by VMAF, a guess of how good it looks to people, from 0 to 100:

| | Switched on | Brightness | Colours | VMAF |
|---|---|---|---|---|
| Dark and noisy, 704 × 576 | Noise | 32.2 → 39.3 | 41.4 → 47.7 | 70 → 79 |
| Like from a tape, 704 × 576 | Noise, Tape | 31.9 → 35.0 | 35.2 → 43.9 | 87 → 89 |
| A small MPEG-4 file, 704 × 576 | Blocks | 29.3 → 29.6 | 41.4 → 41.5 | 69 → 69 |
| | Blocks, strong | 29.3 → 29.5 | 41.4 → 41.4 | 69 → 76 |
| A small H.264 file, 352 × 288 | Blocks | 27.4 → 27.5 | 35.5 → 35.5 | 69 → 68 |
| | Blocks, strong | 27.4 → 27.3 | 35.5 → 36.1 | 69 → 71 |

So noise and tapes gain a lot. From a small file little can be won back: blocks are evened out, which looks calmer but is hardly closer to the original.

**Which network enlarges.** 16 photographs (Kodak) halved and enlarged again, closeness of the brightness to the original in dB, higher is better. "Web" and "poor" were saved as JPEG in between:

| | Clean | Web | Poor |
|---|---|---|---|
| Bilinear (what a player does) | 29.4 | 29.0 | 28.0 |
| Bicubic | 30.6 | 29.9 | 28.4 |
| ArtCNN C4F16 | 32.2 | 30.8 | 28.8 |
| FSRCNNX 16 | 32.6 | 31.1 | 28.8 |
| SESR M5 | 32.8 | 31.0 | 28.7 |
| QuickSRNet small | 32.8 | 31.0 | 28.7 |
| QuickSRNet medium | 33.1 | 31.0 | 28.7 |

QuickSRNet runs best on the Neural Engine, because it is nothing but plain convolutions. None of these makes up texture, which is why faces keep looking like photographs.

## Tried and dropped

- **The whole network on the Neural Engine.** Its own way of sampling is far too slow for the deformable step.
- **Several pictures in one Neural Engine call.** At the size of the chip's memory its compiler hangs for minutes.
- **Letting the earliest pictures go first on the Neural Engine.** One call at a time halves the speed, two cost a tenth, three change nothing. The four windows need their overlap.
- **Motion estimation on the graphics chip too.** Slower with three mosaics.
- **Longer windows while watching.** Slower.
- **Ready-made filters for old videos.** FFmpeg's `nlmeans`, `bm3d`, `atadenoise`, `dctdnoiz` and `deblock`, each with several strengths, on videos made worse on purpose: against noise none came as near to the original as following the movement does, and where they took much away, they blurred. Against blocks they hardly changed anything.
- **Fine lines from the network alone, in every picture.** Half of its change laid over the cleaned picture is closer to the original than all of it, and seeing every eighth picture is nearly as good as seeing each.
- **Letting the brightness guide the colours of a tape** (a guided filter). It makes colourful pictures dull. Now only the edges that the brightness has are added.
- **Patches with 10 bits for 10-bit video.** The browser treats them differently from the video; 8 bits match far better.
- **Enlarging on the graphics chip as well** when the Neural Engine is busy. No faster: the graphics chip has enough to do with the rest.
- **Listening once more after the last word that was heard,** in the hope of a sentence the speech model had skipped in the noise. It found one short sentence in two of five tries, and needed an eighth more passes.
- **Letting the speech library find the pauses itself** (whisper.cpp's own use of the voice model). Its cuts are too close to the words, and it leaves out everything the voice model misses.
- **A lower threshold for the voice model.** For most lines it misses it says "nobody" with full certainty.
- **Telling the translation model what the film is about.** Parts of the note end up in the translation.
- **The real QuickJS** for YouTube's JavaScript: 7 seconds for a look-up instead of 3.
- **Letting FFmpeg fetch videos from websites itself.** Servers see that it is no browser, every reader would load everything again, and an address that runs out in the middle would end the video.
- **FlashVSR v1.1,** the one before FlashVSR+. With MLX it needed 12 GB for 896 × 512, and more than three times as long.
- **FlashVSR looking at all windows of a large picture,** instead of as many as there are in 1280 × 768. No difference to be seen, and the same time: it stays with its authors' rule.
- *Not tried:* sending the page raw pictures to draw for super-resolution and 60 fps. That is 460 MB a second, and every busy moment of the page would drop some. Encoded video plays without the page's help.

## Easy to get wrong

- **VideoToolbox converts colours by itself** when the labels on a picture differ from the encoder's settings. Pictures are therefore labelled like the encoder right before encoding (`toEncoder`).
- **FFmpeg makes VideoToolbox's file header from a test picture**, which is never full range. `encoderParameters` corrects it.
- **Chromium turns full-range video into limited range** before a page sees it, and says "limited". The engine's patches stay full range (`view.full`).
- **4:2:2 and 4:4:4 video has more colour samples than the output.** They have to be averaged, not copied (`copy_f`). Converted files have the colour detail of 4:2:0, also in ProRes.
- **Decode times from FFmpeg's VideoToolbox encoder only suit an even frame rate.** Phones record uneven ones; `decodeTime` in `exporter.cpp` works them out from the display times.
- **A colour test must not compare the picture with itself.** Ours once did, and missed that ProRes was shown in wrong colours. It now uses the true numbers, read by another decoder.
- **The Neural Engine gets some networks wrong.** RIFE's fourth look is a chain of `x + convolution(x)` with 24 channels at 240×136; on an M2 Pro its numbers were off by more than half, on the processor they were right. With the addition worked into the convolution's weights they are right on both, and faster. Compare every converted network with the original on the chip it will run on.
- **Better quality from a website arrives in the middle.** The first piece in the new quality may begin a little after the time one asks for. A stream that starts with "the picture on screen" then begins in the old quality, again and again. Hence `exact`, and the true time in `better`.
- **A page that moves its player loads all frames in it again** (YouTube does). `page.js` makes a new one when that happens.
- **In the sandbox's rules a narrow "deny" wins over a wide "allow".** `lock.mm` therefore denies `file-read*` as a whole and allows it as a whole for the engine's own folders.
- **`await app.whenReady()` at the top of a module never ends.** Electron waits for the module to be loaded before it says that it is ready. Use `.then(…)`.
- **ggml usually carries the source of its graphics code and compiles it at the first start.** After every update that took 17 seconds for listening and 27 for translating. `build.sh` compiles it ahead (`GGML_METAL_EMBED_LIBRARY=OFF`), and `default.metallib` lies beside each program; now it is two seconds, plus a few for the first piece.
- **macOS runs JavaScript four times slower without `com.apple.security.cs.allow-jit`,** also in a program that is only signed for this computer. Signing again without `--entitlements` takes the permission away.
- **What is kept of a look-up must not hold on to its `signal`.** It belonged to a dialog that was closed long ago; the next look-up with it ended at once.
- **A `<video>` that begins at 0 has nowhere to go to,** so it never says `seeked`, and the callback for its first picture does not always come while it is paused. Comparing then showed the improved picture on both sides. `beside.js` looks at `loadeddata` as well.
- **A program out of an app's folder is that app to macOS,** whatever it does there: also a command in a terminal, which then gets the double click on the app.
- **A signal that a script ignores is ignored by everything it starts.** With `trap ''` in `put.sh`, a new version, and the file server inside an AppImage, no longer ended when they were asked to. What is caught with `trap :` is as usual again in what the script starts.
- **Chromium writes over the command line and the environment of its processes** on Linux. Running copies are therefore found by their program (`/proc/PID/exe`). For an AppImage that is its little file server, which is there as long as the app is.
- **When a start was cut off, macOS can ask at the next one whether to open the app's windows again,** and the app does not come up until somebody has answered. A new version would then seem not to work. With `ApplePersistenceIgnoreState` (in `main.js`) macOS does not look at what it kept from before.
- **Windows holds on to files for a while,** also after the program in them has ended: a virus scanner may still read them. What can't be removed at once is left for the next time (`gone` in `updates.js`).
- **`chrome.dom.openOrClosedShadowRoot` throws for anything but an `HTMLElement`,** for an SVG icon for example.
- **Apple's programs show no HEVC in an MP4 that is labelled `hev1`,** as files from MKV and transport streams are. `cut.cpp` writes `hvc1`.
- **FlashVSR undoes mosaics,** whether they are to be restored or not. Whatever makes up details after the restoring has to get the places back that stay as they are. The engine for tests can't show whether it does, because it restores all of them: `tests/stays.py` takes the real one.
- **Some decoders leave out the first sound after a cut.** One packet more, before the part begins, gives them something to start with.
- **A window that is dragged with `-webkit-app-region` gets no clicks and no double-clicks** where it can be dragged.
- **A filter with `url(#…)` does nothing to a frame from another origin** (Chrome keeps pages from measuring what is in it that way). The frame has to do it itself.
- **`object-view-box` says which part of a video fills its place, but does not cut off the rest:** where there is room beside that part, one sees what is beyond it. `clip-path` cuts.
- **A canvas shows a video's colours a little darker than the page does,** by 9 of 255 in one of our clips. Pictures of a page can only be compared with other pictures of the page.
- **Once a `<video>` goes through Web Audio there is no way back,** and a page's `AudioContext` that runs keeps a Mac from going to sleep. So the sound goes that way only when something is set, and rests 8 seconds after a pause.
- **Through Web Audio, Chrome no longer makes up for the delay of wireless headphones.** `Sound.late` in `sound.js` does.
- **At 60 pictures a second a picture of the original can be due a hundredth of a second later** than the one on screen. While paused it never came, and comparing showed the improved picture on both sides. `beside.js` therefore goes to the exact time.
- **Something that is said at most every 30 ms can leave out the last word,** and then nobody makes up for it: everything was restored, but the player had only heard of a part and would have waited for the rest. In `pipeline.cpp` a thread of its own says how far everything is (`reportLoop`). The check `bench --jumps 12 --ahead 4.6` depends on that last word.
- **Apple's encoder writes "level 4.0" for any number of pictures a second** in H.264. That is right for 30 of them in Full HD. A TV that can show no more would take 60 and stumble, instead of saying no. `raiseLevel` in `media.cpp` puts it right.
- **A Chromecast remembers from the video before** at which speed it was played and which language its subtitles had. Both have to be said each time.
- **It reads subtitles twice:** what is between `&lt;` and `&gt;` it takes for a style and leaves it out. So they are written as `‹` and `›`.
- **Apple's player stops when a piece is larger than the list has promised** ("Segment exceeds specified bandwidth"). The list promises a lot.
- **It waits one second for the first bytes of a piece.** Then it takes a lesser picture from the list, and stays with it for long. After a jump the engine needs longer than that in 4K. Sending the head of the answer at once does not help; an empty box (`free`) every quarter of a second does, until the piece is there.
- **Google's player begins with what it takes for a slow network,** so with the smallest picture. It climbs later, and that costs a wait. With the same rate for all it takes the first one that the TV can show.
- **Both leave out what doesn't suit the screen only if every line in the list has its `VIDEO-RANGE`,** also those with ordinary colours.
- **What Apple's HEVC encoder writes before the first picture depends on the quality it is set to.** With H.264 it does not. So the quality can not change in the middle of a stream.
- **A WebGL canvas gets more than 8 bits only with `alpha: true`,** although it is never transparent.
- **Referer.** Many servers of video files answer only if the request seems to come from their website. The extension's requests get the page's address, for that tab alone.

## Tests

`scripts/test.sh VIDEO` makes neutral clips in 24 formats from any video, paints a number into every picture and checks:

| Part | Question |
|---|---|
| `engine` | Are the engine's pictures the file's, also after jumps and when FFmpeg takes over? How fast is it? |
| `convert` | Does a converted file have every picture at its time, the same colours, sound, subtitles and chapters? How close is the restored area to the truth? |
| `cut` | Does a part that is cut out begin and end with the right picture, with its sound and its subtitles? Are the right pictures in a GIF, at the right times? |
| `clean` | Do cleaned pictures come nearer to the original, while what is pixelated stays as hidden as before? Is it as set in the tab, while watching and in a copy, and do faded colours come back? |
| `photos` | Are pictures of all kinds read and written as they are, upright, with their colours and notes? Do they come nearer to the original where they are restored, enlarged and cleaned, and stay the same everywhere else? Does the window show and save them, one or many? |
| `formats` | Does every format play, with each patch on the picture it was made for, in the right colours? Does HDR look as the browser itself would show it? Is the same picture drawn without WebGL? |
| `seek` | Does a jump land on the right picture? Do single steps, the end and starting over work? |
| `watch` | How long does a jump take? Is any picture missed, does playback have to wait? |
| `queue` | Do the conversion queue, settings, history, broken files and a crash of the engine behave, also when a graphics driver is behind it? |
| `saving` | Are pixelated areas restored in an overview? Are several parts one video, in the order of the list, both ways? |
| `folders` | Does a whole folder get its copies in the right places, is what needs nothing left out, does it wait for room on the disk, and does it go on after a restart? |
| `own` | Do picture and sound come out as they were set, for this video only, also in a copy? Are the stripes gone from old recordings? Does the next video start by itself only when it should? |
| `playlist` | Which files belong together? Is the right one next, does nothing start by itself, does a part repeat, is the speed right, is the list there the next time? |
| `subtitles` | Are the right subtitles chosen, shown at their time, two at once, in their own style, and remembered? |
| `making` | Are the right subtitles made from speech, at the right times, translated and kept? |
| `redraw` | Does FlashVSR draw a picture, a sample and a marked part, make way for what is more urgent, and go on where it was after a pause and when the app was killed? |
| `stays` | Is what stays pixelated as it was after FlashVSR, also in a picture that was turned? (With the real engine.) |
| `links` | Are videos on a website found, played, downloaded and opened again, alone, all at once or only their sound, also when their addresses run out or the website stops? |
| `command` | Does the command `beryl` do what it says, for pictures, videos and links, also in a real terminal? Does it say what is wrong, end with the right number, and leave nothing behind when it is stopped? |
| `tv` | Is a Chromecast found, does it get the right video, in the best way it can show, do jumps, speed, volume and subtitles work, and what happens when something goes wrong? (Without the window; needs the internet for Google's page.) |
| `remote` | Is the window the remote of a TV: does the video go on there from where it is, do buttons, keys, settings, subtitles and the next video go along, is it here again afterwards? |
| `phone` | Does the lock work as it is meant to? Is a phone let in only with its code, does everything on it do what it says, also for a TV, and does it find its way back after it was asleep? |
| `browser` | Does the improved picture lie over a page's video in Chrome, in step with it, also after a pause and a jump? Is the video shown as it was set in the extension's window, and is it as before afterwards? Does the button on it save the sound, and open the video in the app where it was? |

Four more, and `tests/command.mjs`, run on every system, and on GitHub's computers with each app that is built there: `tests/packed.mjs` (is everything in a packed app, and does it run?), `tests/tour.mjs` (does the tour point at the right things, and is all as before when it is over?), `tests/locked.mjs` (is the engine for web video locked in, and does it work there?) and `tests/update.mjs` (does the app put a new version in its place, and keep the old one when that does not work?).

Neutral footage is mostly taken for class 1 by the detector. The test build of the engine (`engine/build.sh --test`) therefore restores both classes; the app never contains it.
