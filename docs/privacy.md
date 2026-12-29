# Privacy

[Guide](README.md) · before: [How fast it is](guide/speed.md)

Beryl improves pictures, makes subtitles and converts on your own computer. No video, name or setting is uploaded. There is no account, and it sends no statistics and no reports about crashes.

## What goes over the internet, and when

| When | To whom | What they get to know |
|---|---|---|
| While Beryl is open, every four hours | GitHub | That somebody at your internet address asks for Beryl's newest version. You can switch this off in the settings |
| When you open a link, or give one to `beryl download` | The website | That somebody at your internet address watches the video, as with any browser |
| When you first open a link; from then on once a day, or when a website does not work | GitHub | That somebody asks for the newest version of [yt-dlp](https://github.com/yt-dlp/yt-dlp), the program that finds videos on websites |
| When you first make subtitles | [Hugging Face](https://huggingface.co/algoprog/subtitle-models) | That somebody downloads the models for them. Later no internet is needed |
| When you first use FlashVSR | [Hugging Face](https://huggingface.co/algoprog/FlashVSR-Plus-Turbo-MLX) | The same, for its model |
| When you use a Chromecast | Google | A Chromecast loads its player from Google, as it always does |

## What stays in your own network

- **A TV** gets the video straight from your computer. It is only told where to fetch it, how long it is, the languages of its subtitles, and "Beryl" as its title.
- **A phone** as the remote talks straight to your computer, encrypted with a key that only the code on your screen tells. Whoever scans the code while it is there gets in; "Remove", in the same place, shuts a phone out again. The phone knows the names of the videos in your playlist and of the recent ones, and nothing else about them.

## What the extension for Chrome does

- **It can read and change your data on all websites,** as Chrome warns. It needs that to find a video on any page, and to use your sign-in for a download when you ask for it.
- **Its scripts run in pages only** while Beryl is open and the switch is on, or when you open the picture settings there. They talk to nobody but the app on this computer.
- **Your sign-in** at a website is used only when you press the button on its page, only if the video can't be had without, and only for that website. Beryl forgets it after a quarter of an hour, or when it is closed.
- **From a private window** nothing is remembered.

## What is kept on your computer

- **The history:** a list of the videos you opened, where you stopped, their picture and sound settings, and the subtitles you made for them. In the settings you can clear it or switch it off.
- **What the system shows:** its own controls for media (on a Mac the Control Center) show only "Beryl", nothing about the video.
- **Everything is in one folder,** which you can look into or delete: `~/Library/Application Support/Beryl` on a Mac, `%APPDATA%\Beryl` on Windows, `~/.config/Beryl` on Linux.

And `Q` [hides Beryl at once](guide/watching.md#hiding-beryl).
