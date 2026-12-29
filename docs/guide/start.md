# Getting started

[Guide](../README.md) · next: [Watching](watching.md)

## Installing it

Take the file for your computer from the [front page](../../README.md#get-it). Then:

- **On a Mac** (macOS 15 or newer) open the file and drag Beryl to Applications. The Apple menu › About This Mac says which chip your Mac has.
- **On Windows** (10 or newer) Windows asks the first time whether to trust the installer, because it is not signed: "More info", then "Run anyway".
- **On Linux** (from 2022 or newer) allow the AppImage to be run as a program, or install the package: `sudo apt install ./Beryl-linux-amd64.deb`.

## The first minutes

1. **Take the tour.** Beryl offers to show you around: a minute from one real button to the next, with a short film to try them on. You can take it again from the settings or the Help menu.
2. **Drop a video on the window,** or use File › Open Video. It starts within about a second and is improved ahead of what you see. The lighter bar at the bottom shows how far that is.
3. **Press `C`** and drag the line: the original on the left, the improved picture on the right.

The very first start takes longer, on a Mac about six seconds, because the models are prepared for the chip. After that it is about one second there. Switching on super-resolution or 60 fps for the first time can take a few seconds too.

## What your computer needs

To improve pictures while you watch, it needs a fast graphics chip, like those in Macs with Apple chips.

- **Macs with Apple chips** are what Beryl was made for. It was tested on one computer: a MacBook Pro with M2 Pro and 16 GB. [How fast it is there](speed.md)
- **Windows, Linux and Macs with Intel chips** need a graphics chip with a Vulkan driver (a Mac has what is needed) for restoring, super-resolution and 60 fps, and a fast one to do it while you watch. Converting works at any speed, and all the rest works without such a chip. These versions are new and were not yet tried with a real graphics chip: [what is known](../windows-and-linux.md)
- **[FlashVSR](flashvsr.md)** needs a Mac with an Apple chip and 16 GB of memory.

## New versions

Beryl looks for a new version by itself and fetches it. It goes in when you quit, and is there the next time you open it. If you don't want to wait: "Update Ready" on the first page shows what is new and has a button "Restart Now", which also opens again the video you were watching. In the settings you can switch this off, or look for a new version at once. What is new in each version is on the [releases page](https://github.com/algoprog/beryl/releases).

- **It does not get in your way.** Nothing is replaced while a video is open, while something is downloaded or converted (also [in a terminal](command-line.md)), or when the computer is being shut down.
- **Only what was published here is used.** Its size and checksum have to be right. On a Mac it also has to be signed by the same people as the version you have.
- **If the new version does not start, the one before comes back** by itself. On Windows its installer does the work; if that fails, you keep the version you have.
- **Installed from the .deb,** it asks for your password, like everything that changes the system. So nothing happens there before you press "Install…".

Until version 1.1 Beryl was called Lada Player.
