# Beryl

A video player for Mac, Windows and Linux that restores pixelated (mosaic) areas while you watch. It can also make the picture sharper (super-resolution) and smoother (60 pictures a second), all at the same time: in its own window, in videos on websites in Chrome, and in converted copies. It plays and downloads videos from links, one or a whole list. It finds the next episode, and knows chapters. A video that is too dark, too quiet or filmed the wrong way up is put right with a few clicks, and old videos and small files are cleaned: of noise, of blocks, and of what tapes leave behind. A small player stays in front of your work, and parts of a video become files or GIFs of their own, or several of them one video. A whole folder of videos is converted in one go. With AirPlay or a Chromecast, your TV shows the better picture, too. On a Mac with an Apple chip, FlashVSR can draw short clips and single pictures again, with far more details. It shows all kinds of subtitles, and makes its own from what is said, in the language you want. It runs the open models of the [Lada](https://github.com/ladaapp/lada) project, and a few more, on an engine written for speed. The work is done on your computer: no video, name or setting leaves it, unless you send a video to your TV.

![Beryl with a drawn film: the pixelated original on the left, restored on the right](docs/beryl.jpg)

This is an unofficial app, not made or endorsed by the authors of Lada. Until version 1.1 it was called Lada Player.

## Get it

| For | |
|---|---|
| A Mac with an Apple chip (M1 or newer) | [Beryl-mac-arm64.dmg](https://github.com/algoprog/beryl/releases/latest/download/Beryl-mac-arm64.dmg) |
| A Mac with an Intel chip | [Beryl-mac-x64.dmg](https://github.com/algoprog/beryl/releases/latest/download/Beryl-mac-x64.dmg) |
| Windows | [Beryl-win-x64.exe](https://github.com/algoprog/beryl/releases/latest/download/Beryl-win-x64.exe) |
| Linux, Intel or AMD | [Beryl-linux-x86_64.AppImage](https://github.com/algoprog/beryl/releases/latest/download/Beryl-linux-x86_64.AppImage) or [Beryl-linux-amd64.deb](https://github.com/algoprog/beryl/releases/latest/download/Beryl-linux-amd64.deb) |
| Linux, ARM | [Beryl-linux-arm64.AppImage](https://github.com/algoprog/beryl/releases/latest/download/Beryl-linux-arm64.AppImage) or [Beryl-linux-arm64.deb](https://github.com/algoprog/beryl/releases/latest/download/Beryl-linux-arm64.deb) |

- **On a Mac** (macOS 15 or newer) open the file and drag Beryl to Applications. The Apple menu › About This Mac says which chip it has.
- **On Windows** (10 or newer) Windows asks the first time whether to trust the installer, because it is not signed: "More info", then "Run anyway".
- **On Linux** (from 2022 or newer) allow the AppImage to be run as a program, or install the package: `sudo apt install ./Beryl-linux-amd64.deb`.

Once it is there, Beryl [updates itself](#new-versions). What is new in each version is on the [releases page](https://github.com/algoprog/beryl/releases). You can also [build it yourself](docs/building.md).

To improve pictures while you watch, it needs a fast graphics chip, like those in Macs with Apple chips. The versions for Windows, Linux and Macs with Intel chips are new, and were not yet tried with a real graphics chip: [what is known](docs/windows-and-linux.md).

## Using it

**The first time** Beryl offers to show you around: a minute from one real button to the next, with a short film to try them on. You can take the tour again from the settings or the Help menu.

**Watch:** drop a video on the window, or use File › Open Video. It starts within about a second and is improved ahead of what you see. The lighter bar at the bottom shows how far that is.

**From a website:** File › Open Link takes the address of a page with a video, to play it here or to download it. See [below](#videos-from-links).

**Choose what is done:** three switches at the bottom of the video work on their own or together, also while it plays.

| Switch | Key | Does |
|---|---|---|
| Restore | `R` | Fills in pixelated areas |
| Super-resolution | `S` | A sharper picture with as many pixels as your screen has. For videos smaller than the screen |
| 60 fps | `H` | Adds pictures in between, so that movement is smooth. For videos with fewer than 50 pictures a second |

**Compare:** press `C` and drag the divider: the original on the left, the improved picture on the right. `O` shows only the original.

**What comes next:** the button next to Play goes to the next video. For an episode of a series or a part of a course that is the next one in the same folder. When a video ends, the next one is offered; it starts by itself only with "Repeat: Playlist" on. See [below](#playlist-chapters-and-speed).

**Picture and sound:** brighter, turned, zoomed in, up to four times as loud, with clearer voices: for the video you are watching, and only for that one. See [below](#picture-and-sound).

**Old videos and small files:** noise, blocks, the flicker of tapes and faded colours can go, while you watch and in copies. See [below](#old-videos-and-small-files).

**While you do something else:** the small player stays in front of all other windows. See [below](#the-small-player).

**On your TV:** the button with the screen shows the video there, and the window becomes the remote. See [below](#on-your-tv).

**From your phone:** it can be the remote, without anything to install on it. See [below](#your-phone-as-the-remote).

**Keep something:** the picture you see, a part of the video, a GIF, or an overview of all of it. See [below](#keeping-a-picture-a-part-or-a-gif).

**Subtitles:** the button with "cc" opens the panel for them. A video that has none can get some: "Make Subtitles…" writes down what is said and translates it. See [below](#subtitles).

**Convert:** use the convert button at the bottom right of a video, or drop several videos at once. Choose there which of the three it gets. The original is never changed; the copy is called "… (restored)". Sound tracks, subtitles, chapters and titles come along. Super-resolution makes the copy twice as wide and high, at most 4K; or [FlashVSR](#flashvsr) draws it again, which takes much longer. If you have changed the picture or the sound of the video, the window asks whether the copy gets that, too.

**Convert a whole folder:** drop it on the window, or use File › Convert Folder. See [below](#whole-folders).

| Format | Good for |
|---|---|
| MP4 with HEVC | Small files; Apple devices and most others made since 2017 |
| MP4 with H.264 | Playing everywhere; larger files |
| MKV with HEVC | Keeping every sound track and subtitle exactly as it is |
| MOV with ProRes 422 | Editing; very large files |

**Settings:** "Fast" finds nearly all pixelated areas. "Accurate" looks harder and takes more of the computer. The list of recent videos can be cleared or turned off.

| Key | Does | Key | Does |
|---|---|---|---|
| `Space` | Play or pause | `C` | Compare with the original |
| `←` `→` | 5 seconds back or forward | `O` | Show the original |
| `J` `L` | 10 seconds back or forward | `R` `S` `H` | Restoring, super-resolution, 60 fps |
| `0` to `9` | Jump to 0% to 90% | `F` | Full screen |
| `,` `.` | One picture back or forward | `Esc` | Leave full screen, or close the video |
| `<` `>` | Slower or faster | `V` | Subtitles on or off |
| `A` `B` | Repeat from here, to here | `Z` `X` | Subtitles 0.1 s earlier or later |
| `Page ↑` `Page ↓` | The chapter before or after | `⌘O` `⌘U` | Open a video, open a link |
| `P` `N` | The video before or after | `⌘T` `⌘E` `⌘I` `⌘P` `⌘L` | The panel: subtitles, sound, picture, playback, playlist |
| `↑` `↓` | Volume, up to 400% | `⌘J` | Downloads and conversions |
| `M` | Mute | `⌘+` `⌘−` `⌘0` | Larger, smaller, the whole picture |
| `I` | The small player, and back | `⌘⇧R` `⌘⇧L` | Turn right, turn left |
| `G` or `⌘S` | Save the picture you see | `⌘⇧S` | Save a part, a GIF, an overview |
| `Q` | Pause, mute and hide Beryl at once | `⌃⌥Q` | The same, from any other program |
| `T` | Show the video on a TV | `?` | This list |

On Windows and Linux it is `Ctrl` instead of `⌘`, and `Ctrl+Alt+H` instead of `⌃⌥Q`. On a Mac's keyboard without `Page ↑` and `Page ↓`, they are `fn` with `↑` and `↓`. On a keyboard with other letters, such as Greek or Cyrillic ones, the keys are in the same places.

The **media keys** and the buttons on headphones work too, also while another program is in use: play and pause, and to the next video or the one before; where there is none, 10 seconds forward or back. The system's own controls (on a Mac the Control Center) show only "Beryl", nothing about the video.

## Picture and sound

The button with the sliders at the bottom right opens the panel for these. What you set there is for this video only: the next one is as it was made, and this one has it again when you open it the next time (as long as the list of recent videos is not switched off).

**Picture**

- **Brightness, contrast, colour, warmth, tint.** A double-click on a slider puts it back. While you compare (`C`), the original is on the left of the line.
- **Bring Back Faded Colours** looks through the video and sets these five for you: black becomes black again, white white, and the cast of old film and tapes goes away. If nothing has faded, it says so and changes nothing.
- **Zoom** up to 400%: with the slider, with two fingers, or with `⌘+` and `⌘−`. Drag the picture to move it. "Fill the window" leaves no black bars and cuts off what does not fit.
- **Turn Left, Turn Right, Mirror,** and **Shape** for a picture that is too wide or too narrow.
- **Old videos and small files:** see [below](#old-videos-and-small-files).
- **Stripes:** recordings from television and camcorders have fine ones where something moves. Beryl sees that by itself, takes them out, and shows twice as many pictures a second, as a television does. If it is wrong about a video, choose "Remove" or "Leave".

**Sound**

- **Volume** up to 400%, for what was recorded too quietly. Above 100% it is for this video only. Loud places are held back, so that nothing crackles.
- **Clearer voices** brings out what is said, and lowers the music and the noise around it.
- **Equaliser:** eight ready-made ones, such as Voices, Music, Films and More bass.
- **Track,** if the video has several, such as other languages.
- **Timing:** when the sound comes too early or too late, in steps of 0.05 seconds.

## Old videos and small files

In the tab **Picture**, for the video you watch, and in the window for converting, for copies. While the video plays, `C` shows the original beside it.

| What bothers you | What to switch on |
|---|---|
| It crawls and shimmers, mostly in dark scenes | **Noise.** Beryl compares each picture with those before and after it: what they agree on is the picture, the rest is noise |
| Small squares, smeared areas, dirt around edges, as in small files | **Blocks.** "Strong" also draws the fine lines again that such files have lost, as they might have been |
| It is from a tape: the light flickers, colours run over the edges of things | **Tape.** Good together with "Noise" |
| Pale, yellowish or pinkish | The button **Bring Back Faded Colours** |

- **All of it goes together** with restoring, super-resolution, 60 fps, the small player and a TV.
- **How fast it is:** on a Mac with an M2 Pro, Full HD can be cleaned while it plays, also with 60 pictures a second. With restoring, super-resolution and 60 fps on as well, Full HD with 30 pictures a second just keeps up; smaller videos have plenty of time. If a video is too large for your computer, the tab says so. A copy can always be cleaned.
- **It does not work wonders.** What a small file has lost is gone. "Strong" draws what is likely, so letters that can hardly be read may come out wrong. Start with "Normal".
- **What is pixelated stays pixelated** here. That is what Restore is for.

## Playlist, chapters and speed

Two buttons at the bottom right open the panel for these: the one with the sliders for playback, and the one next to it for the playlist.

**Playlist** shows what comes before and after this video.

- **It makes itself** from the folder the video is in: the episodes of a series in their order, the parts of a course, the clips of one day. Other films in the same folder stay out.
- **Put your own together** with "+", or drop videos and folders on the open list. Drag a row to move it. Such a list stays until you clear it, and the first page offers to go on with it.
- **Shuffle** mixes the order.
- **At the end of a video** a card offers the next one, and the Next button lights up. Nothing starts by itself, unless you choose **Repeat: Playlist**: then one video follows the other, and after the last one the first.

**Playback** has the rest:

- **Speed** from 0.25× to 4×; voices keep their pitch. It stays for the videos after this one, until you change it or quit. With super-resolution or 60 fps, more than 1× needs a computer that keeps up: else the picture has to wait now and then.
- **Repeat** this video, or only a part of it: "From here" and "To here", or the keys `A` and `B`. The part is marked on the bar at the bottom. A click outside it lets you go on.
- **Chapters,** if the video has some. They are marked on the bar too, with their names when the mouse is over it.

- **Sleep timer:** playing stops after 15 minutes to 2 hours, or at the end of the video. You choose each time what happens then: Beryl pauses, the computer goes to sleep, or Beryl quits. The sound fades out just before. Half a minute ahead a message offers 15 more minutes. Downloads and conversions are finished first.

## The small player

The button next to full screen, or `I`, moves the picture into a small window that stays in front of all others: on every desktop, and on a Mac also in front of programs in full screen. Everything goes on there as it is: restoring, super-resolution, 60 fps, subtitles, your picture and sound settings.

- **Move it** by dragging the picture, and make it larger or smaller at its edges. It opens there again the next time.
- **With the mouse over it** it shows what is needed: play, 10 seconds back and forward, and the bar to jump. The keyboard stays with the program you are working in; the media keys always work.
- **Back to the large window:** a double-click, the button at the top right, or `I` again.

## On your TV

The button with the screen, or `T`, shows the video on a TV, with everything you have switched on: restored, sharper, smoother, with your picture and sound settings. The window becomes the remote.

| With | For | From |
|---|---|---|
| AirPlay | An Apple TV, and TVs that know AirPlay themselves (many by LG, Samsung, Sony and others). "AirPlay…" opens the Mac's own list | Macs |
| Chromecast | A Chromecast, and TVs and boxes with Google TV or Android TV. They are in Beryl's list after a few seconds | Macs, Windows, Linux |

- **From the window** you pause, jump, go to the next video, change the speed (0.5× to 2×), and switch subtitles and improvements. The TV's own remote works, too. With a Chromecast, the volume in the window is that of the TV; with AirPlay only the TV's remote can change it.
- **Use the computer for other things meanwhile.** It only has to stay on, with Beryl open. While the TV plays, it does not go to sleep by itself.
- **Subtitles** appear in the TV's own style. You can switch them at any time without a pause, and also have them made while you watch. Styled ones become plain text. Those that are pictures (Blu-ray, DVD) can't be shown there.
- **The picture** has up to 3840 × 2160 pixels (4K) and 60 pictures a second, and HDR stays HDR, where the TV can show that. Any other TV gets up to 1920 × 1080, in ordinary colours. The window says what is on: "Playing in 4K with HDR". When the network or the computer is too slow for the better picture, the TV gets the simpler one by itself.
- **It stops on the TV** when you press `Q` or `⌃⌥Q`, close the video, or quit Beryl, and when the sleep timer is up.
- **The first time** macOS asks whether Beryl may look for devices in your network; it needs that for Chromecasts. Windows asks whether Beryl may be reached from your network, because the TV fetches the video from your computer. Both have to be in the same network. A VPN can get in the way.
- **Who gets to know what:** the video goes from your computer straight to the TV, within your own network. The TV is only told where to fetch it, how long it is, the languages of its subtitles, and "Beryl" as its title. A Chromecast loads its player from Google, as it always does.
- **Not possible:** comparing with the original, single pictures forward and back, and saving a picture while the TV shows the video; TVs that know neither AirPlay nor Chromecast (DLNA).

This is new. It was tried with Google's own player for the TV and with Apple's, but not yet with a real TV. If yours does not play along, [tell us](https://github.com/algoprog/beryl/issues).

## Your phone as the remote

"Phone as Remote…", in the settings and in the Playback menu, shows a code. Scan it once with your phone's camera. A page opens in the phone's browser, and that is the remote: there is nothing to install.

- **Play and pause, jump, change the volume,** go to the next video or the one before. While a TV shows the video, the phone is the remote of the TV.
- **Choose a video** from the playlist or from the recent ones. Their names are on the phone then, and nothing else about them.
- **Send a link:** paste the address of a page with a video, and it plays or downloads on the computer, in the quality you choose.
- **Keep it at hand:** put the page on the home screen of the phone. On an iPhone that is "Add to Home Screen" behind the Share button, on Android in the menu of the browser.
- **It works while** Beryl is open on the computer and the phone is in the same network, not in a Wi-Fi for guests. Windows asks the first time whether Beryl may be reached from your network. While Beryl is [hidden](#hiding-beryl), the phone shows nothing of it and can do nothing.
- **Who gets to know what:** nobody else. The phone talks straight to your computer, and nothing goes through the internet. What they say is encrypted with a key that only the code tells. So whoever scans the code while it is on your screen gets in. "Remove", in the same place, shuts a phone out again.

This is new. It was tried with the browser parts of Google and Apple, but not yet with a real phone. If yours does not play along, [tell us](https://github.com/algoprog/beryl/issues).

## Keeping a picture, a part or a GIF

The button with the camera, or `G`, saves the picture you see. The tab **Save**, behind the button with the sliders, has the rest. Where something goes, Beryl asks each time.

- **Picture:** in the video's full size, with all that is improved and set, without subtitles. It can also be copied, to paste it elsewhere.
- **A part of the video** as a file of its own: "From here" where it begins, "To here" where it ends. It repeats until you save it, so you see what you get. It takes only seconds, because nothing is converted: the part is as good as the video, and as it is in the file, without restoring. (With restoring, use Convert.) In MP4 and MOV it begins exactly at your mark. MKV and WebM can only begin at certain pictures: Beryl says how much earlier that is.
- **Several parts as one video:** "Add the Marked Part" puts the part you have marked into a list. Mark the next one, and so on; drag them into the order you want. "Join…" makes one video of them, in one of two ways. **As they are:** in seconds, with nothing lost, but a part can begin a little earlier than your mark. Beryl says beforehand how much. **Exactly by your marks:** that means converting, so it takes longer, and restoring and all the rest can be done with it. Chapters, subtitles and all sound tracks come along.
- **GIF:** the same part, up to 30 seconds, as a small moving picture without sound that plays everywhere. It shows what you see: restored, and with your picture settings. Three sizes.
- **With FlashVSR,** on a Mac with an Apple chip: the picture or the part drawn again, larger and with more details. See [below](#flashvsr).
- **Overview:** one picture with up to 20 small ones from the whole video, each with its time. Pixelated areas are restored in them, too, if Restore is on. That takes a few seconds more.

An MP4 or MOV that begins in the middle still holds the few seconds before your mark, up to the last whole picture: players skip them, but they are in the file. If nobody is to see them, convert the part instead.

## Whole folders

Drop a folder on the window, or use File › Convert Folder. All videos in it are converted, and those in the folders inside it, one after the other.

- **Where the copies go,** you choose each time: next to each original, or into a new folder that is sorted like the old one inside.
- **What is left out:** videos that already have a copy. And if only Restore is on, also those with nothing pixelated in them: Beryl looks through each video first. On a Mac with an M2 Pro that takes about a minute for an hour of video. Both can be switched off.
- **In the list** the folder is one row: how much is done, how long the rest takes, which video is being worked on and what went wrong. "Show all" has every video, and one that was left out can be converted after all.
- **It goes on by itself** the next time you open Beryl, if you quit it in the middle. If the disk is nearly full, or is not there any more, it waits until you press "Continue". A single video that you convert meanwhile comes first.
- Copies that Beryl has made are not converted again. Projects and libraries of other programs, such as the one of Photos, are left alone.

At most 2,000 videos at a time.

## FlashVSR

Super-resolution makes a picture sharper while you watch, and keeps to what is there. [FlashVSR](https://github.com/OpenImagingLab/FlashVSR_Plus) goes further: it draws every picture again and adds details that fit, such as the threads of a cloth or the leaves of a tree. That is far too much work for watching, even for a fast Mac. So it is for converting.

| What | Where |
|---|---|
| A whole clip | Convert, then Super-resolution, then "FlashVSR" beside "Method" |
| A marked part | The tab Save, below "A part of the video" |
| A single picture | The tab Save, beside "Save Picture…" |

- **You choose the size** each time: as it is, HD or Full HD. Beside each you see how long it will take on your Mac. It gets better at that with every use.
- **A small video is best made HD,** which is what Beryl suggests. The smaller the finished picture, the more shapes in it come out wrong: at 640 × 266 even the signs on large buttons did, which were right in HD.
- **Try two seconds first.** "Try Two Seconds First…" makes a sample from the place you are watching, and shows it beside the quick method. A line between the two follows the mouse.
- **It works in the background.** While a video plays that needs the graphics chip, it rests.
- **It goes on where it was,** by itself: after a pause, when you have quit Beryl, or when the Mac was switched off in the middle. If you cancel it, "Go on" picks it up again, as long as it is in the list.
- **The rest works with it:** pixelated areas are restored first, 60 fps come last, and the sound, subtitles and chapters come along.
- **What Beryl leaves pixelated stays so.** FlashVSR would draw something in its place. So faces, and with Restore off all pixelated areas, get their old pixels back in the finished picture. Only an area that the detector doesn't see is drawn over.

| Finished size | One minute of video takes |
|---|---|
| 854 × 480 | about 16 minutes |
| 1280 × 720 | about 35 minutes |
| 1920 × 800, a wide film | about 1 hour 10 minutes |
| 1920 × 1080 | about 1 hour 35 minutes |

That was measured on a MacBook Pro with M2 Pro (16 graphics cores), with 24 pictures a second and nothing else at work. With 30 pictures a second it takes a quarter longer, and more graphics cores make it faster. The sample takes one to five minutes, a single picture a quarter of a minute to a little over one.

**What it adds is made up.** It fits, but it is not what was there. Small writing often comes out as other letters, and a small face can become that of somebody else. Never use the result to identify a person or to read something. That is what the sample is for: look at faces and writing in it.

**It needs** a Mac with an Apple chip and 16 GB of memory. The first time it downloads its model (1.9 GB). After that no internet is needed, and nothing is uploaded. It can't make pictures larger than Full HD.

## Hiding Beryl

`Q` pauses, mutes and hides Beryl at once, wherever you are in it. While you are in another program, `⌃⌥Q` does the same (`Ctrl+Alt+H` on Windows and Linux). When you come back, the video is where it was, and a button turns the sound on again.

## Videos from links

"Open Link…" (`⌘U`, on the first page and in the File menu) takes the address of a page with a video, or of a video itself. You can also paste an address or drop it on the window. After a few seconds you see what was found and in which qualities, with their sizes. Then:

- **Play** shows it here, with everything a file has: the three switches, jumps, comparing, subtitles made from what is said. It is in the list of recent videos too and goes on where you were.
- **Download** saves it in your Downloads folder, as the website has it: MP4, or MKV where the format asks for it. **Only the sound** makes a sound file of it: M4A, or MP3 where the website has that. The list behind the button at the top right shows how far it is; there it can be stopped and go on later. Two are downloaded at a time.

The same button is in the player, for a video you are watching from a link.

**A whole list:** the address of a playlist, a channel or a page with several videos shows all of them (up to 500). Choose one, or take them all: **Play All** makes them your playlist, and **Download All** fetches them one after the other, up to the quality you choose, or only their sound. "Cancel waiting" in the list of downloads stops what has not begun.

- **Websites:** YouTube and most others with videos. The work is done by [yt-dlp](https://github.com/yt-dlp/yt-dlp), a free program that knows well over a thousand of them. Beryl downloads it the first time (55 MB) and brings it up to date by itself, because websites change often. Only what its makers have signed is used.
- **Not possible:** copy-protected videos (Netflix, Disney+ and the like), and live streams until they are over.
- **Videos that only show when you are signed in:** open their page in Chrome and use the button there, see [below](#the-button-on-videos).
- **Who gets to know what:** the website, that somebody at your internet address watches the video, as with any browser. GitHub, once a day or when a website does not work, that somebody asks for the newest version of yt-dlp.

Only download what you have the right to.

## Subtitles

Beryl shows the subtitles that are in a video and those in files next to it. The button with "cc" at the bottom of the video opens a panel for them:

- **Show:** which ones. "Add File…" takes a file from anywhere; you can also drop it on the video. Files beginning with the video's name are found by themselves (`Film.srt`, `Film.en.srt`), also in a folder `Subs` or `Subtitles`.
- **Second line:** another language at the same time, for learning one or for watching together.
- **Look:** size, height (down into the black bar below the picture), colour, and a shadow, a box or nothing behind the text.
- **Timing:** when subtitles come too early or too late, in steps of 0.1 seconds. For this video.

It remembers what you chose, for the video and for the next ones: the language, on or off, the look. At first it shows a file with the video's name, or your language when the sound is in another one. "Your language" is the one your computer is set to.

| Kind | |
|---|---|
| SRT, WebVTT, SAMI, MicroDVD, text in MP4 | In the look you choose. Old files that are not in Unicode are read too; the language of a file without a name for it is worked out from its words |
| ASS, SSA | As their maker styled them, with the fonts in the video or on this computer; or in your own look |
| Blu-ray (PGS, `.sup`), DVD (VobSub, `.idx` and `.sub`), television (DVB) | These are pictures: only size and height can change |

### Making subtitles

"Make Subtitles…", in the same panel and in the File menu, listens to what is said in a video, writes it down and translates it. It only does so when you ask.

| | |
|---|---|
| **From** | What is said, or subtitles the video already has in another language. Those are the better choice if there are any |
| **Spoken** | The app finds out the language by itself. Choose it here if it gets it wrong |
| **Into** | English, or one of 138 other languages, or "As it is spoken". It remembers your choice |

- **The first time** it downloads what it needs: 0.6 GB for listening, and 1.3 GB for translating, if the video is in another language. After that no internet is needed: the work is done on your computer, and nothing is uploaded.
- **You can go on watching.** It begins where you are in the video, and after a jump it goes on from there. The picture comes first: while the computer has much to do for it, the subtitles take longer.
- **They are kept** with the video, also when you move or rename the file. "Stop" keeps what there is, and "Go On" makes the rest. If you close the video in the middle, it goes on when you open it again. "Clear History" deletes them too, and with the history switched off none are kept.
- **For other players,** "Save as a File" below them puts them next to the video as `Film.en.srt`. For a video from a link they go to your Downloads folder.

## Videos in Chrome

With a small extension the app improves videos on websites too: on YouTube, in the players of most other websites, and plain video files. The improved picture lies exactly over the website's video, which goes on playing below it with its sound and its controls.

Setting it up takes about a minute, once. "Set Up…" next to "Videos in Chrome" on the app's first page has buttons for the first two steps:

1. Have the folder "Chrome extension" ready ("Show in Finder", or "Show in Folder").
2. Open `chrome://extensions` in Chrome.
3. Switch on "Developer mode" at the top right, and leave it on. Chrome asks for this with every extension that does not come from its store.
4. Drag the folder onto that page.

From then on you turn it on and off with the switch in the app, or with the app's button in Chrome (behind the puzzle piece, where it can be pinned). That button also has the three switches for the picture and says what is happening in the page.

**Picture settings,** in the same window, are for the video on the page: brightness, contrast, colour, warmth, zoom, turning, mirroring, shape, and no black bars. Chrome does that itself, so it also works while Beryl is not open. It is for that video only, until you leave its page or press Reset. If the video shows the browser's own controls, they are turned along with it.

- **The app has to be open.** Its window may be closed: on Windows a small icon next to the clock shows then that Beryl is still there, and has a menu to quit it. On Linux the window has to stay open.
- **A video starts as it is**; the improved picture follows after about two seconds. If the computer can not keep up for a moment, you see the website's own picture.
- **One video at a time:** the one that plays, with sound before a silent one, else the largest. Small ones (previews) are left alone.
- **Pages that were open before** you switched it on may have to be loaded again. The button says so.
- **Private windows:** allow it in `chrome://extensions` › Beryl › Details › "Allow in Incognito".
- **These stay as they are,** also with the picture settings: copy-protected videos (Netflix, Disney+ and the like), and a few websites that let no extension into their pages, or lock the frame their player sits in.
- Chrome warns that the extension can read and change your data on all websites. It needs that to find a video on any page, and to use your sign-in for a download when you ask for it. Its scripts run in pages only while the app is open and the switch is on, or when you open the picture settings there, and they talk to nobody but the app on this computer.
- Edge, Brave and other browsers built like Chrome should work the same way. Only Chrome was tried.

### The button on videos

While the app is open and the switch is on, a round button appears at the top right of a video when the mouse is over it. It offers:

- **To download it:** a click on one of the qualities, or on "Only the sound", saves it in your Downloads folder.
- **To open it in Beryl:** it goes on there, in a window of its own, from where it was on the page, with the playlist, subtitles made from what is said, and everything else. The page's video is paused.

Beryl's window in Chrome's bar has the same two, also for videos where the button finds no place. The button on the videos can be switched off there.

- **Your sign-in** at a website is used only when you press the button on its page, only if the video can't be had without, and only for that website. Beryl forgets it after a quarter of an hour, or when it is closed. For the website it counts as if you had watched the video yourself.
- **From a private window** nothing is remembered: a video opened in Beryl from there comes neither into the list of recent videos nor into your playlist.
- Short loops, cameras and copy-protected videos get no button.

To remove the extension: `chrome://extensions` › Beryl › Remove, and turn the switch in the app off.

## New versions

Beryl looks for a new version by itself and fetches it. It goes in when you quit, and is there the next time you open it. If you don't want to wait: "Update Ready" on the first page shows what is new and has a button "Restart Now", which also opens again the video you were watching. In the settings you can switch this off, or look for a new version at once.

- **It does not get in your way.** Nothing is replaced while a video is open, while something is downloaded or converted, or when the computer is being shut down.
- **Only what was published here is used.** Its size and checksum have to be right. On a Mac it also has to be signed by the same people as the version you have.
- **If the new version does not start, the one before comes back** by itself. (On Windows its installer does the work; if that fails, you keep the version you have.)
- **Installed from the .deb,** it asks for your password, like everything that changes the system. So nothing happens there before you press "Install…".
- GitHub gets to know that somebody at your internet address asks for Beryl's newest version, every four hours while it is open.

## Good to know

- **A restored area is a guess.** Pixelation removes detail for good. The network fills in something plausible that fits the pictures around it; it does not bring back what was there. Never use the result to identify a person or to read something.
- **Faces are left pixelated, on purpose.** What the detector takes for a mosaic over a face or head is not restored, in the player, in converted files or in Chrome, and FlashVSR leaves it as it is, too. The detector can be wrong in both directions.
- **Super-resolution and 60 fps guess, too**, but far less. (FlashVSR guesses [much more](#flashvsr).) Super-resolution keeps to what is in the picture and was chosen to look natural, not over-sharpened. In very fast movement the added pictures can smear at edges. Nothing is added across a cut.
- **Made subtitles have mistakes:** wrong names, words that were misheard, a "he" that should be a "she". There are more of them with loud music, when several people talk at once, and in languages few people speak. Do not rely on them where a wrong word does harm.
- **A video from a link starts after a few seconds**, not at once: the website is asked first, which takes three to five seconds, and the first time ten more, for the program that does it.
- **HDR** videos are as bright and colourful in the player as they were made, on a screen that can show it, with all you have switched on. On any other screen they get ordinary colours. Converted to HEVC or ProRes they stay HDR, and so do parts that are cut out. Pictures and GIFs have ordinary colours.
- **Interlaced** video (old camcorders, some DVDs and television recordings) is shown without its stripes, if the file says that it is interlaced. If it does not say so, there is a [setting](#picture-and-sound).
- The first start takes longer, on a Mac about six seconds, because the models are prepared for the chip. After that it is about one second there. Switching on super-resolution or 60 fps for the very first time can take a few seconds too.
- **On a Mac with an Apple chip** it was made, and tested on one computer: a MacBook Pro with M2 Pro and 16 GB.
- **On Windows, on Linux and on Macs with Intel chips** restoring, super-resolution and 60 fps need a graphics chip with a Vulkan driver (a Mac has what is needed), and to do it while you watch, a fast one; converting works at any speed. These versions are new and were not yet tried with a real graphics chip: [what is known](docs/windows-and-linux.md).

## Speed on a Mac with an Apple chip

Measured on the MacBook Pro with M2 Pro. 1080p video with a pixelated area in every single picture, which is the hardest case. Restoring alone:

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

Converting 1080p runs at about 120 pictures a second with one area and about 40 with three. With all three switched on, 10 seconds of video took 8.4 seconds (to 4K with 60 pictures a second). For comparison: Lada itself, on the graphics chip of the same computer, restored 49 pictures a second with one area.

Making subtitles: 3 minutes 20 seconds of a film in Japanese were written down and translated into English in 14 seconds, and the first line was there after 6. That makes about ten minutes for a film of two hours, if the computer has nothing else to do. While a video plays with all three switched on, it takes about twice as long, and the picture does not suffer.

## From the source

On a Mac with an Apple chip:

```sh
scripts/run.sh video.mp4         # run the app from this folder
scripts/package.sh --install     # make the app in dist/ and copy it to Applications
scripts/test.sh some-video.mp4   # make neutral test clips from any video and run all tests
```

- [How it works](docs/how-it-works.md): the parts, the measurements, and what was tried and dropped
- [Building](docs/building.md): what is needed, the tests, the models
- [Windows, Linux and Macs with Intel chips](docs/windows-and-linux.md): what is different there, and what has been tried
- [Making a version](docs/releasing.md): how the apps are built, tried, signed and published

The engine also works by itself: `engine/dist/lada-engine convert in.mp4 out.mp4 --upscale 1 --smooth 1`.

## Licence

Free software under the [AGPL 3.0](LICENSE.md), like Lada itself. [Credits](CREDITS.md) lists everything it is built on. Only restore and download videos you have the right to work with.
