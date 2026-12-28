# Subtitles

[Guide](../README.md) · before: [Picture and sound](picture-and-sound.md) · next: [Videos from links](links.md)

<img src="../pictures/subtitles.webp" width="600" alt="A film with subtitles in English, a second line in Spanish, and the panel for them" />

Beryl shows the subtitles that are in a video and those in files next to it. The button with "cc" at the bottom of the video opens the panel for them.

- **Show:** which ones. "Add File…" takes a file from anywhere; you can also drop it on the video. Files beginning with the video's name are found by themselves (`Film.srt`, `Film.en.srt`), also in a folder `Subs` or `Subtitles`.
- **Second line:** another language at the same time, for learning one or for watching together.
- **Look:** size, height (down into the black bar below the picture), colour, and a shadow, a box or nothing behind the text.
- **Timing:** when subtitles come too early or too late, in steps of 0.1 seconds. For this video.

It remembers what you chose, for the video and for the next ones: the language, on or off, the look. At first it shows a file with the video's name, or your language when the sound is in another one. "Your language" is the one your computer is set to.

## Making them

"Make Subtitles…", in the same panel and in the File menu, listens to what is said in a video, writes it down and translates it. It only does so when you ask.

- **From:** what is said, or subtitles the video already has in another language. Those are the better choice if there are any.
- **Spoken:** Beryl finds out the language by itself. Choose it here if it gets it wrong.
- **Into:** English, or one of 138 other languages, or "As it is spoken". It remembers your choice.

How it goes:

- **The first time** it downloads what it needs: 0.6 GB for listening, and 1.3 GB for translating, if the video is in another language. After that no internet is needed: the work is done on your computer, and nothing is uploaded.
- **You can go on watching.** It begins where you are in the video, and after a jump it goes on from there. The picture comes first: while the computer has much to do for it, the subtitles take longer. [How long it takes](speed.md#making-subtitles)
- **They are kept** with the video, also when you move or rename the file. "Stop" keeps what there is, and "Go On" makes the rest. If you close the video in the middle, it goes on when you open it again. "Clear History" deletes them too, and with the history switched off none are kept.
- **For other players,** "Save as a File" below them puts them next to the video as `Film.en.srt`. For a video from a link they go to your Downloads folder.
- **They have mistakes:** wrong names, words that were misheard, a "he" that should be a "she". There are more of them with loud music, when several people talk at once, and in languages few people speak. Do not rely on them where a wrong word does harm.

## Kinds of subtitles

| Kind | |
|---|---|
| SRT, WebVTT, SAMI, MicroDVD, text in MP4 | In the look you choose. Old files that are not in Unicode are read too; the language of a file without a name for it is worked out from its words |
| ASS, SSA | As their maker styled them, with the fonts in the video or on this computer; or in your own look |
| Blu-ray (PGS, `.sup`), DVD (VobSub, `.idx` and `.sub`), television (DVB) | These are pictures: only size and height can change |
