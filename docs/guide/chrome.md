# Videos in Chrome

[Guide](../README.md) · before: [Videos from links](links.md) · next: [On your TV, and your phone as the remote](tv-and-phone.md)

<img src="../pictures/chrome.webp" width="600" alt="A page with a video, and on it Beryl's button with its menu" />

With a small extension Beryl improves videos on websites too: on YouTube, in the players of most other websites, and plain video files. The improved picture lies exactly over the website's video, which goes on playing below it with its sound and its controls.

## Setting it up

It takes about a minute, once. "Set Up…" next to "Videos in Chrome" on Beryl's first page has buttons for the first two steps:

1. Have the folder "Chrome extension" ready ("Show in Finder", or "Show Folder" on Windows and Linux).
2. Open `chrome://extensions` in Chrome.
3. Switch on "Developer mode" at the top right, and leave it on. Chrome asks for this with every extension that does not come from its store.
4. Drag the folder onto that page.

From then on you turn it on and off with the switch in Beryl, or with Beryl's button in Chrome (behind the puzzle piece, where it can be pinned). That button also has the three switches for the picture and says what is happening in the page.

**To remove it:** `chrome://extensions` › Beryl › Remove, and turn the switch in Beryl off.

## The button on videos

While Beryl is open and the switch is on, a round button appears at the top right of a video when the mouse is over it. It offers:

- **To download it:** a click on one of the qualities, or on "Only the sound", saves it in your Downloads folder.
- **To open it in Beryl:** it goes on there, in a window of its own, from where it was on the page, with the playlist, subtitles made from what is said, and everything else. The page's video is paused.

Beryl's window in Chrome's bar has the same two, also for videos where the button finds no place. The button on the videos can be switched off there. Short loops, cameras and copy-protected videos get no button.

## Picture settings

They are in the same window, for the video on the page: brightness, contrast, colour, warmth, zoom, turning, mirroring, shape, and no black bars. Chrome does that itself, so it also works while Beryl is not open. It is for that video only, until you leave its page or press Reset. If the video shows the browser's own controls, they are turned along with it.

## Good to know

- **Beryl has to be open.** Its window may be closed: on Windows a small icon next to the clock shows then that Beryl is still there, and has a menu to quit it. On Linux the window has to stay open.
- **A video starts as it is;** the improved picture follows after about two seconds. If the computer can not keep up for a moment, you see the website's own picture.
- **One video at a time:** the one that plays, with sound before a silent one, else the largest. Small ones (previews) are left alone.
- **Pages that were open before** you switched it on may have to be loaded again. The button says so.
- **These stay as they are,** also with the picture settings: copy-protected videos (Netflix, Disney+ and the like), and a few websites that let no extension into their pages, or lock the frame their player sits in.
- **Other browsers:** Edge, Brave and others built like Chrome should work the same way. Only Chrome was tried.

## What it may do, and what it does

Chrome warns that the extension can read and change your data on all websites. It needs that to find a video on any page, and to use your sign-in for a download when you ask for it. Its scripts run in pages only while Beryl is open and the switch is on, or when you open the picture settings there, and they talk to nobody but the app on this computer.

- **Your sign-in** at a website is used only when you press the button on its page, only if the video can't be had without, and only for that website. Beryl forgets it after a quarter of an hour, or when it is closed. For the website it counts as if you had watched the video yourself.
- **Private windows:** allow it in `chrome://extensions` › Beryl › Details › "Allow in Incognito". Nothing is remembered from there: a video opened in Beryl comes neither into the list of recent videos nor into your playlist.
