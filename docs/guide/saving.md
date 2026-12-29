# Saving, cutting and converting

[Guide](../README.md) · before: [On your TV, and your phone as the remote](tv-and-phone.md) · next: [Photos and other pictures](pictures.md)

| You want | Use |
|---|---|
| The picture you see | The button with the camera, or `G` |
| A part of the video, a GIF, several parts as one video, an overview | The tab **Save** (`⌘⇧S`), behind the button with the sliders |
| A copy of the whole video, restored, sharper, smoother or in another format | The button for converting at the bottom right, or drop several videos at once |
| Copies of all videos in a folder | Drop the folder on the window, or File › Convert Folder |
| Photos and other pictures made better | Drop them on the window: [Photos and other pictures](pictures.md) |
| Any of it from a script | [`beryl convert`](command-line.md#videos) in a terminal |

## A picture, a part or a GIF

<img src="../pictures/save.webp" width="600" alt="The tab Save: this picture, a part of the video from 7:14 to 7:21, several parts as one video" />

Where something goes, Beryl asks each time.

- **Picture:** in the video's full size, with all that is improved and set, without subtitles. It can also be copied, to paste it elsewhere.
- **A part of the video** as a file of its own: "From here" where it begins, "To here" where it ends. It repeats until you save it, so you see what you get. It takes only seconds, because nothing is converted: the part is as good as the video, and as it is in the file, without restoring. (With restoring, use Convert.) In MP4 and MOV it begins exactly at your mark. MKV and WebM can only begin at certain pictures: Beryl says how much earlier that is.
- **Several parts as one video:** "Add the Marked Part" puts the part you have marked into a list. Mark the next one, and so on; drag them into the order you want. "Join…" makes one video of them, in one of two ways. **As they are:** in seconds, with nothing lost, but a part can begin a little earlier than your mark. Beryl says beforehand how much. **Exactly by your marks:** that means converting, so it takes longer, and restoring and all the rest can be done with it. Chapters, subtitles and all sound tracks come along.
- **GIF:** the same part, up to 30 seconds, as a small moving picture without sound that plays everywhere. It shows what you see: restored, and with your picture settings. Three sizes.
- **Overview:** one picture with up to 20 small ones from the whole video, each with its time. Pixelated areas are restored in them, too, if Restore is on. That takes a few seconds more.
- **With FlashVSR,** on a Mac with an Apple chip: the picture or the part drawn again, larger and with more details. See [FlashVSR](flashvsr.md).

An MP4 or MOV that begins in the middle still holds the few seconds before your mark, up to the last whole picture: players skip them, but they are in the file. If nobody is to see them, convert the part instead.

## Converting

Choose in the window which of the three the copy gets: restoring, super-resolution, 60 fps. [Old videos and small files](picture-and-sound.md#old-videos-and-small-files) can be cleaned there, too. The original is never changed; the copy is called "… (restored)". Sound tracks, subtitles, chapters and titles come along.

- **Super-resolution** makes the copy twice as wide and high, at most 4K. Or [FlashVSR](flashvsr.md) draws it again, which takes much longer.
- **If you have changed the picture or the sound** of the video, the window asks whether the copy gets that, too.
- **HDR** stays HDR in HEVC and ProRes, and in parts that are cut out. Pictures and GIFs have ordinary colours.

| Format | Good for |
|---|---|
| MP4 with HEVC | Small files; Apple devices and most others made since 2017 |
| MP4 with H.264 | Playing everywhere; larger files |
| MKV with HEVC | Keeping every sound track and subtitle exactly as it is |
| MOV with ProRes 422 | Editing; very large files |

## Whole folders

<img src="../pictures/folders.webp" width="600" alt="Downloads and conversions: a folder with six videos, two of them done, one being worked on" />

All videos in the folder are converted, and those in the folders inside it, one after the other.

- **Where the copies go,** you choose each time: next to each original, or into a new folder that is sorted like the old one inside.
- **What is left out:** videos that already have a copy. And if only Restore is on, also those with nothing pixelated in them: Beryl looks through each video first. On a Mac with an M2 Pro that takes about a minute for an hour of video. Both can be switched off.
- **In the list** the folder is one row: how much is done, how long the rest takes, which video is being worked on and what went wrong. "Show all" has every video, and one that was left out can be converted after all.
- **It goes on by itself** the next time you open Beryl, if you quit it in the middle. If the disk is nearly full, or is not there any more, it waits until you press "Continue". A single video that you convert meanwhile comes first.
- Copies that Beryl has made are not converted again. Projects and libraries of other programs, such as the one of Photos, are left alone.

At most 2,000 videos at a time.
