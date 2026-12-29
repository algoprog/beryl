# Videos from links

[Guide](../README.md) · before: [Subtitles](subtitles.md) · next: [Videos in Chrome](chrome.md)

<img src="../pictures/link.webp" width="600" alt="Open Link: the address of a page, the video that was found, its qualities, Download and Play" />

"Open Link…" (`⌘U`, on the first page and in the File menu) takes the address of a page with a video, or of a video itself. You can also paste an address or drop it on the window. After a few seconds you see what was found and in which qualities, with their sizes. Then:

- **Play** shows it here, with everything a file has: the three switches, jumps, comparing, subtitles made from what is said. It is in the list of recent videos too and goes on where you were.
- **Download** saves it in your Downloads folder, as the website has it: MP4, or MKV where the format asks for it. **Only the sound** makes a sound file of it: M4A, or MP3 where the website has that. The list behind the button at the top right shows how far it is; there it can be stopped and go on later. Two are downloaded at a time.

The player has a button for downloading, too, for a video you are watching from a link.

**A whole list:** the address of a playlist, a channel or a page with several videos shows all of them (up to 500). Choose one, or take them all: **Play All** makes them your playlist, and **Download All** fetches them one after the other, up to the quality you choose, or only their sound. "Cancel waiting" in the list of downloads stops what has not begun.

Without the window it goes with [`beryl download`](command-line.md#downloads) in a terminal.

## Which websites

YouTube and most others with videos. The work is done by [yt-dlp](https://github.com/yt-dlp/yt-dlp), a free program that knows well over a thousand of them. Beryl downloads it the first time (55 MB) and brings it up to date by itself, because websites change often. Only what its makers have signed is used.

- **It starts after a few seconds,** not at once: the website is asked first, which takes three to five seconds, and the first time ten more, for the program that does it.
- **Not possible:** copy-protected videos (Netflix, Disney+ and the like), and live streams until they are over.
- **Videos that only show when you are signed in:** open their page in Chrome and use [the button there](chrome.md#the-button-on-videos). That also helps when a website takes your computer for a robot, as YouTube does now and then with any video.
- **Who gets to know what:** the website, that somebody at your internet address watches the video, as with any browser. More in [Privacy](../privacy.md).

Only download what you have the right to.
