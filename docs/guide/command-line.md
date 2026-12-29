# In a terminal

[Guide](../README.md) · before: [FlashVSR](flashvsr.md) · next: [Good to know](good-to-know.md)

Beryl also works without its window: for scripts, for many files at once, or on a computer you only reach through a terminal. It does what the window does, with the same networks.

```sh
beryl convert Film.mp4
beryl enhance Photo.jpg
beryl download https://example.org/video
```

`beryl help` says what there is, and `beryl help convert` every option of one command.

## Setting it up

| Your computer | What to do |
|---|---|
| A Mac | Settings › Terminal › "Set Up…". macOS asks for your password, because the command goes to `/usr/local/bin` |
| Windows | Nothing: the installer does it. A terminal that was open before has to be opened again |
| Linux, the .deb | Nothing |
| Linux, the AppImage | Settings › Terminal › "Set Up…", which puts it into `~/.local/bin`. Or use the file itself: `./Beryl-linux-x86_64.AppImage convert Film.mp4` |

On a Mac you can make the link yourself, too, in any folder where your terminal looks for programs:

```sh
ln -s /Applications/Beryl.app/Contents/Resources/bin/beryl ~/.local/bin/beryl
```

When Beryl updates itself, the command is new as well.

## Videos

```sh
beryl convert Film.mp4                                       # restored, next to the original
beryl convert Film.mp4 --upscale --smooth -o Better.mp4      # sharper and smoother as well
beryl convert Film.mp4 --start 1:30 --end 2:10               # only this part
beryl convert Tape.avi --no-restore --noise --tape           # an old tape
beryl convert Holiday -o Restored                            # a whole folder
```

| Option | What it does |
|---|---|
| `--no-restore` | Leaves pixelated areas as they are |
| `--upscale` | Super-resolution: twice as wide and high, at most 4K |
| `--smooth` | 60 pictures a second |
| `--flashvsr same`, `hd` or `fullhd` | Draws every picture again with [FlashVSR](flashvsr.md), on a Mac with an Apple chip. Takes very long |
| `--noise`, `--blocks`, `--tape` | Cleans [old videos and small files](picture-and-sound.md#old-videos-and-small-files); `--strongly` does more of the first two |
| `--accurate` | Looks harder for pixelated areas |
| `--start`, `--end` | Only what is between these times |
| `--format mp4`, `mkv` or `mov` | The kind of file. MP4 as usual |
| `--codec hevc`, `h264` or `prores` | [How it is stored](saving.md#converting). HEVC as usual |
| `--quality smaller`, `balanced` or `best` | How large it gets |

Of a folder it takes all videos, also those in the folders inside it, but none that has a copy already, or nothing pixelated in it. `--all` takes every one.

## Pictures

```sh
beryl enhance Photo.jpg                          # restored, and twice as large
beryl enhance Photo.jpg --scale 4 --noise        # four times as large, without noise
beryl enhance Scans --scale 1 -o Restored        # a folder, in the size they have
```

`--scale` is 1, 2 or 4. `--format jpg` or `png` chooses the kind of file. `--no-restore`, `--noise`, `--blocks`, `--strongly`, `--accurate`, `--flashvsr` and `--all` are the same as for videos. More about it: [Photos and other pictures](pictures.md)

## Downloads

```sh
beryl download https://example.org/video                     # up to 1080p, into the folder you are in
beryl download https://example.org/video --quality best      # the best there is
beryl download https://example.org/video --sound             # only the sound
beryl download https://example.org/video --list              # what there is, without downloading it
beryl download https://example.org/list --items 1,3-5 -o Series
```

`--quality` takes a height, like 720. Of a playlist `--all` takes every video and `--items` some of them. The websites are the same as [in the window](links.md#which-websites), and so is what can't be had: copy-protected videos, and what only shows when you are signed in.

## For all of them

- **`-o` or `--output`** is a folder, or a name for the file. Without it a copy goes next to its original, and a download into the folder you are in.
- **Nothing is replaced.** If there is a file with that name, the new one is called "… 2". With a name of your own, Beryl says so and stops, unless you add `--overwrite`.
- **`-q` or `--quiet`** says nothing but what went wrong.
- **`Ctrl+C`** stops it, and nothing half finished is left. `Ctrl+Z` and `fg` let it rest and go on, except on Windows. A command that was stopped begins anew the next time, so long work with FlashVSR is better done in the window, which goes on where it was.
- **The window can be open meanwhile.** Both need the same graphics chip, so a video that you watch can stop now and then. A new version of Beryl only goes in once the command has ended.

## In scripts

Only the names of finished files go to standard output, one a line. All the rest, such as how far it is, goes to standard error. So this downloads a video and restores it:

```sh
beryl convert "$(beryl download https://example.org/video)"
```

| It ends with | When |
|---|---|
| 0 | All went well. That can mean that there was nothing to do |
| 1 | Something went wrong. It says what, and does the rest of the files all the same |
| 2 | It did not understand you |

- **Linux without a screen** is fine, also as root. In a container take the .deb: an AppImage needs FUSE, which most containers don't have.
- **A computer without a graphics chip,** such as most servers, can convert, clean and download, but not restore, enlarge or smooth. Beryl says so, and `--no-restore` leaves that out.
