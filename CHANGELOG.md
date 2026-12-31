# What changed

Each version of Beryl, newest first. A release takes its notes from the first part.

## 1.16.2 · 31 December 2026

Restoring on Linux with Intel's graphics chips. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **Mended:** on Linux, Beryl crashed when it began to restore on the graphics chips in Intel's processors of the 11th to 14th generation, in some of the 10th, and in small ones like the N100. Their driver stumbled over one of the networks. Now Beryl asks for it in a way the driver can cope with. Thank you to everyone who reports such a thing!
- **Tried with Intel's real driver, but not yet on such a chip.** If you have one, [tell us how it goes](https://github.com/algoprog/beryl/issues/1).
- **Everything else** is as it was in 1.16.1.

## 1.16.1 · 29 December 2026

"Set Up…" for the terminal works on a Mac. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **Mended:** on a Mac, "Set Up…" beside "Terminal" in the settings only showed an error. Now macOS asks for your password, and the command "beryl" is there.
- **New since 1.16.0, which came out on the same day:** photos and other pictures get better, one at a time with before and after, or a whole folder. And "beryl convert", "beryl enhance" and "beryl download" do their work in a terminal, without the window.

## 1.16.0 · 29 December 2026

Photos and other pictures, and Beryl in a terminal. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **Photos get better, too:** drop one on the window, or press "Enhance Pictures…". What is pixelated in it is restored, it becomes up to four times as wide and high, and noise and blocks go. The networks are the same as for videos, FlashVSR on Macs with Apple chips included.
- **Before and after:** a line follows the mouse, and a click takes you close. Then save the picture next to the original, in Pictures or anywhere else, or copy it.
- **Several pictures, or a whole folder,** go through the list of conversions, all with the same choices.
- **The rest of a picture stays as it was:** its colours, what the camera has written into it, what is transparent. The original is never changed.
- **In a terminal:** "beryl convert Film.mp4", "beryl enhance Photo.jpg" and "beryl download" with a link do their work without the window, also in scripts and on a Linux without a screen. "beryl help" says what else there is.
- **How to get the command:** on Windows and with the .deb it is there at once. On a Mac, and for the AppImage, press "Set Up…" beside "Terminal" in the settings.
- **Mended:** comparing right at the beginning of a paused video could show the improved picture on both sides.

## 1.15.0 · 28 December 2026

Old videos and small files look better. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **Noise,** mostly in dark scenes, goes away: Beryl compares each picture with those before and after it, and keeps what they agree on.
- **Blocks and smeared areas,** as in small files, are evened out. "Strong" also draws the fine lines again that such a file has lost.
- **Tapes:** the light no longer flickers, and the colours are back where they belong.
- **Faded colours:** one button finds what is missing in black, white and the colours of a video, and sets the sliders. There is a new one for tint, from green to pink.
- **While you watch and in copies,** in the tab "Picture" and in the window for converting, also for a whole folder, and together with restoring, super-resolution and 60 fps.

## 1.14.0 · 28 December 2026

Your phone as the remote. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **Scan a code once,** and your phone plays, pauses, jumps and changes the volume. There is nothing to install: the remote is a page in the phone's browser. The code is in the settings, behind "Phone as Remote…".
- **Choose what plays** from the playlist or the recent videos.
- **Send a link:** paste the address of a page with a video on the phone, and it plays or downloads on the computer.
- **For the TV, too:** while a TV shows the video, the phone is its remote.
- **Only in your home network, and encrypted.** Nobody gets in without the code, and you can shut a phone out again.

## 1.13.0 · 28 December 2026

Several parts as one video, and whole folders. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **Join parts of a video:** in the tab "Save" of the panel, mark a part and press "Add the Marked Part", then the next one. Drag them into the order you want. "Join…" makes one video of them.
- **Two ways, you choose each time:** as they are, which takes seconds and loses nothing, but a part can begin a little earlier than your mark; or exactly by your marks, converted, with restoring and all the rest if you like.
- **Convert a whole folder:** drop it on the window, or use File › Convert Folder. The copies go next to the originals or into a new folder that is sorted like the old one: you choose each time.
- **What needs nothing is left out:** videos that already have a copy, and with Restore alone those with nothing pixelated in them. Beryl looks through each one first, about a minute for an hour of video.
- **It goes on by itself** the next time you open Beryl. If the disk is nearly full it waits instead of filling it.

## 1.12.0 · 28 December 2026

HDR as it was made. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **HDR videos are as bright and colourful as they were made,** on a screen that can show it, such as that of a MacBook Pro. Up to now they looked pale. On any other screen they have the right ordinary colours, and so has a picture you save.
- **All the rest goes together with it:** restoring, super-resolution, 60 fps, your own colours, the small player.
- **HDR and 4K on the TV:** a TV that can show them gets them, with up to 3840 × 2160 pixels and 60 pictures a second. The others get what they got before. The window says what is on: "Playing in 4K with HDR".
- When the network or the computer is too slow for the better picture, the TV gets the simpler one by itself.
- Mended: when the computer was busy with other things, a video often stopped once more right after a jump. That happens half as often now.

## 1.11.0 · 28 December 2026

Your videos on a TV. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **Show on a TV:** the new button with the screen, or `T`. The TV shows the video with everything you have switched on, and the window becomes the remote.
- **With AirPlay,** from a Mac: on an Apple TV, and on TVs that know AirPlay. **With a Chromecast,** from any computer: also on TVs with Google TV or Android TV.
- **Subtitles** appear in the TV's own style. You can switch them without a pause, and have them made while you watch.
- **`Q` and `⌃⌥Q`** stop it on the TV as well. The TV never shows the name of a video, only "Beryl".
- You can use the computer for other things meanwhile. It only has to stay on.
- This is new and was not yet tried with a real TV. If yours does not play along, tell us on GitHub.
- Mended: a copy in H.264 with 60 pictures a second in Full HD or 4K said of itself that it had 30. Older devices could stumble over that.
- Mended: when a video had the full range of colours, as some phones and cameras record it, its copy made with FlashVSR did not say so. Players showed it with too much contrast.

## 1.10.0 · 28 December 2026

FlashVSR: short clips and single pictures drawn again, with far more details. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **FlashVSR** (only on Macs with an Apple chip and 16 GB of memory): when you convert a video with super-resolution, choose it beside "Method". It draws every picture again and adds details that fit. That takes long, so Beryl shows beside each size how long it will be on your Mac.
- **For a whole clip, a marked part, or a single picture.** The last two are in the tab "Save" of the panel.
- **Two seconds first:** Beryl makes a sample and shows it beside the quick method, with a line between them that follows the mouse.
- **It goes on where it was,** also after you have quit Beryl or the Mac was switched off. While a video plays that needs the graphics chip, it rests.
- Pixelated areas are restored first. What Beryl leaves pixelated, as it does with faces, stays so with FlashVSR, too.
- What it adds is made up. Small writing often comes out as other letters: look at the sample first. The first time, its model is downloaded (1.9 GB).
- **`⌃⌥Q` hides Beryl from any other program** (`Ctrl+Alt+H` on Windows and Linux), as `Q` does within it.
- **Overviews are restored, too,** if Restore is on.
- Mended: when something went wrong in the middle of a conversion, the ones waiting behind it could fail as well.
- Mended: on a very busy Mac the swap to a new version could be put off to the next time.

## 1.9.1 · 27 December 2026

Restoring without gaps. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- Mended: after a jump to some places a pixelated area stayed as it was for the first moment, up to a third of a second. The same happened at the beginning of a part that was converted or became a GIF.
- Mended: at a flash of light, or where two shots are mixed in one picture, a pixelated area flickered up for a moment.
- Mended: on a busy Mac the first video could stand still for some seconds after Beryl was opened. Where a video still has to wait, Beryl says so.

## 1.9.0 · 27 December 2026

A small player in front of everything, and parts of a video to keep. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **Small player:** the picture in a small window that stays in front of all others, with everything that improves it. `I` opens it and leads back.
- **Save the picture** you see, in full size: `G`, or the camera. Beryl asks each time where it goes.
- **A part of a video as its own file,** in seconds and without converting. Or as a **GIF.** Both are in the new tab "Save" of the panel.
- **An overview:** one picture with many small ones from the whole video, each with its time.
- **Media keys** and the buttons on headphones work, also while another program is in use. The Control Center shows only "Beryl", no longer the name of the video.
- **Sleep timer:** after some time or at the end of the video. Beryl pauses, the computer goes to sleep, or Beryl quits, as you choose each time.
- **`Q` hides Beryl at once:** it pauses, mutes and disappears.
- The keys also work on keyboards with other letters, such as Greek ones.
- Mended: an MP4 with subtitles could not be converted to MKV.
- Mended: in small windows the last buttons of the bar were cut off.

## 1.8.0 · 27 December 2026

Picture and sound, for each video. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

- **Picture:** brightness, contrast, colour, warmth, zoom, turning, mirroring, and another shape. Zoom with two fingers, and drag the picture to move it.
- **Sound:** up to 400% loud without crackling, clearer voices, eight ready-made equalisers, another sound track, and sound that comes earlier or later.
- **For that video only.** Beryl remembers it for the next time, and other videos stay as they are. When you convert one, the window asks whether the copy gets it, too.
- **Old recordings** from television and camcorders no longer have stripes where something moves, and move as smoothly as they were filmed.
- **Videos in Chrome** can be made brighter, turned or zoomed as well: "Picture settings" in the window under Beryl's button. That also works while Beryl is not open.
- **Repeat: Playlist** now lets the next video start by itself. Without it nothing does, as before.
- Mended: super-resolution that is switched on while a video is paused shows at once.
- Mended: with 60 fps on, comparing while paused showed the better picture on both sides of the line.

If Chrome has the extension already, it renews itself.

## 1.7.0 · 26 December 2026

The first version for everybody to download: for Macs with Apple and Intel chips, for Windows and for Linux. [Which file is the right one](https://github.com/algoprog/beryl#get-it)

New since 1.6.0 is what comes next: playlist, chapters, speed.

- **Next episode:** Beryl finds the episodes next to a video by itself. The Next button goes there, and at the end of a video the next one is offered. Nothing starts by itself.
- **Playlist:** put your own together, in the panel on the right, with shuffle and repeat. It is still there the next time.
- **Chapters** are marked on the bar at the bottom, with their names.
- **Speed** from 0.25× to 4×, and **a part of a video again and again**: `A` where it begins, `B` where it ends.
- **A whole playlist from a website** at once, to watch or to download, and **only the sound** of a video as a sound file.
- **Open in Beryl:** a video on a website goes on in Beryl's own window, from where it was. The button on videos in Chrome offers it.
- **On Windows** videos in Chrome go on when Beryl's window is closed. A small icon next to the clock shows that it is still there.
- **Macs with Intel chips:** Beryl runs there too.

Restoring, super-resolution and 60 fps were made and measured on a Mac with an Apple chip. On Windows, Linux and Macs with Intel chips they were tried only with a program that does the work of a graphics chip, not yet with a real one: [what is known](https://github.com/algoprog/beryl/blob/main/docs/windows-and-linux.md). Playing, converting, links, downloads and updates were tried on all of them.

## 1.6.0 · 26 December 2026

For Windows and Linux, too.

- **Windows and Linux:** Beryl does there what it does on a Mac. To improve pictures it needs a graphics chip with a Vulkan driver.
- **New versions come by themselves** and go in when you quit Beryl, or at once with "Restart Now". If one does not start, the version before comes back. The settings have a switch for it.
- **A tour** shows you around the first time you open Beryl. Later you find it in the settings and in the Help menu.

## 1.5.0 · 26 December 2026

Videos from links, and downloads.

- **Open Link** plays a video from a website's address, or downloads it, in the quality you choose. It works with YouTube and well over a thousand other websites, and all three switches work on it: restoring, super-resolution and 60 fps.
- **A download button in Chrome,** on the video itself and in Beryl's window in the toolbar.
- **Save as a File** puts subtitles that were made here next to the video, for other players.
- A jump to a place just behind what is loaded no longer waits for ever.

## 1.4.0 · 25 December 2026

Subtitles made from what is said, and translated into any of 139 languages. The work is done on your computer, only when you ask for it.

## 1.3.0 · 25 December 2026

Subtitles from the video and from files next to it, in all usual kinds, two at once if you like, in a panel on the right.

## 1.2.0 · 25 December 2026

The app is called Beryl now. Until then it was Lada Player.

## Before

Lada Player 1.0 and 1.1: a player that restores pixelated areas while you watch, with super-resolution, 60 pictures a second, converting, and videos in Chrome.
