# How fast it is

[Guide](../README.md) · before: [Good to know](good-to-know.md) · next: [Privacy](../privacy.md)

Measured on a MacBook Pro with M2 Pro. About other computers little is known yet: [Windows, Linux and Macs with Intel chips](../windows-and-linux.md#what-was-tried-and-what-was-not).

## Watching

1080p video with a pixelated area in every single picture, which is the hardest case. Restoring alone:

| Video | Restoring runs at |
|---|---|
| 30 pictures a second, one area | 3.7× real time |
| 60 pictures a second, one area | 2.1× real time |
| 30 pictures a second, three areas at once | 1.5× real time |

With super-resolution to the screen's size (3024×1700) and 60 fps, from 30 pictures a second:

| Switched on | Runs at |
|---|---|
| Super-resolution | 2.8× real time |
| Super-resolution, 60 fps | 2.1× real time |
| Restore (one area), super-resolution | 1.6× real time |
| All three, one area | 1.5× real time; 1.2 to 1.3× while it plays |
| All three, three areas at once | 1.0× real time: only just enough, it may have to wait now and then |
| All three, one area, in Chrome | 1.35× real time |

After a jump the restored picture is there in about a quarter to half a second; with super-resolution or 60 fps it takes about half a second to one second, in Chrome up to two and a half.

How fast old videos and small files are cleaned is [with them](picture-and-sound.md#old-videos-and-small-files).

## Converting

1080p runs at about 120 pictures a second with one area and about 40 with three. With all three switched on, 10 seconds of video took 8.4 seconds (to 4K with 60 pictures a second). For comparison: Lada itself, on the graphics chip of the same computer, restored 49 pictures a second with one area.

[FlashVSR](flashvsr.md#how-long-it-takes) takes much longer: from 16 minutes to an hour and a half for one minute of video.

## Making subtitles

3 minutes 20 seconds of a film in Japanese were written down and translated into English in 14 seconds, and the first line was there after 6. That makes about ten minutes for a film of two hours, if the computer has nothing else to do. While a video plays with all three switched on, it takes about twice as long, and the picture does not suffer.

More measurements, and how they were made: [How it works](../how-it-works.md#measurements)
