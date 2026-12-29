# FlashVSR

[Guide](../README.md) · before: [Photos and other pictures](pictures.md) · next: [In a terminal](command-line.md)

Super-resolution makes a picture sharper while you watch, and keeps to what is there. [FlashVSR](https://github.com/OpenImagingLab/FlashVSR_Plus) goes further: it draws every picture again and adds details that fit, such as the threads of a cloth or the leaves of a tree. That is far too much work for watching, even for a fast Mac. So it is for converting.

| What | Where |
|---|---|
| A whole clip | Convert, then Super-resolution, then "FlashVSR" beside "Method" |
| A marked part | The tab Save, below "A part of the video" |
| A single picture of a video | The tab Save, beside "Save Picture…" |
| A photo or another picture | Drop it on the window, then "FlashVSR" beside "Size" |
| Any of them from a script | `--flashvsr hd` [in a terminal](command-line.md) |

**It needs** a Mac with an Apple chip and 16 GB of memory. The first time it downloads its model (1.9 GB). After that no internet is needed, and nothing is uploaded. It can't make pictures larger than Full HD.

> [!IMPORTANT]
> **What it adds is made up.** It fits, but it is not what was there. Small writing often comes out as other letters, and a small face can become that of somebody else. Never use the result to identify a person or to read something. That is what the sample is for: look at faces and writing in it.

## How it goes

- **You choose the size** each time: as it is, HD or Full HD. Beside each you see how long it will take on your Mac. It gets better at that with every use.
- **A small video is best made HD,** which is what Beryl suggests. The smaller the finished picture, the more shapes in it come out wrong: at 640 × 266 even the signs on large buttons did, which were right in HD.
- **Try two seconds first.** "Try Two Seconds First…" makes a sample from the place you are watching, and shows it beside the quick method. A line between the two follows the mouse.
- **It works in the background.** While a video plays that needs the graphics chip, it rests.
- **It goes on where it was,** by itself: after a pause, when you have quit Beryl, or when the Mac was switched off in the middle. If you cancel it, "Go on" picks it up again, as long as it is in the list.
- **The rest works with it:** pixelated areas are restored first, 60 fps come last, and the sound, subtitles and chapters come along.
- **What Beryl leaves pixelated stays so.** FlashVSR would draw something in its place. So faces, and with Restore off all pixelated areas, get their old pixels back in the finished picture. Only an area that the detector doesn't see is drawn over.

## How long it takes

| Finished size | One minute of video takes |
|---|---|
| 854 × 480 | about 16 minutes |
| 1280 × 720 | about 35 minutes |
| 1920 × 800, a wide film | about 1 hour 10 minutes |
| 1920 × 1080 | about 1 hour 35 minutes |

That was measured on a MacBook Pro with M2 Pro (16 graphics cores), with 24 pictures a second and nothing else at work. With 30 pictures a second it takes a quarter longer, and more graphics cores make it faster. The sample takes one to five minutes, a single picture a quarter of a minute to a little over one.
