# On your TV, and your phone as the remote

[Guide](../README.md) · before: [Videos in Chrome](chrome.md) · next: [Saving, cutting and converting](saving.md)

<img src="../pictures/tv-and-phone.webp" width="600" alt="The film on a TV, and a phone in front of it with the remote" />

Both are new. They were tried with Google's and Apple's own players and browser parts, but not yet with a real TV or a real phone. If yours does not play along, [tell us](https://github.com/algoprog/beryl/issues).

## On your TV

The button with the screen, or `T`, shows the video on a TV, with everything you have switched on: restored, sharper, smoother, with your picture and sound settings. The window becomes the remote.

| With | For | From |
|---|---|---|
| AirPlay | An Apple TV, and TVs that know AirPlay themselves (many by LG, Samsung, Sony and others). "AirPlay…" opens the Mac's own list | Macs |
| Chromecast | A Chromecast, and TVs and boxes with Google TV or Android TV. They are in Beryl's list after a few seconds | Macs, Windows, Linux |

- **From the window** you pause, jump, go to the next video, change the speed (0.5× to 2×), and switch subtitles and improvements. The TV's own remote works, too. With a Chromecast, the volume in the window is that of the TV; with AirPlay only the TV's remote can change it.
- **Use the computer for other things meanwhile.** It only has to stay on, with Beryl open. While the TV plays, it does not go to sleep by itself.
- **The picture** has up to 3840 × 2160 pixels (4K) and 60 pictures a second, and HDR stays HDR, where the TV can show that. Any other TV gets up to 1920 × 1080, in ordinary colours. The window says what is on: "Playing in 4K with HDR". When the network or the computer is too slow for the better picture, the TV gets the simpler one by itself.
- **Subtitles** appear in the TV's own style. You can switch them at any time without a pause, and also have them made while you watch. Styled ones become plain text. Those that are pictures (Blu-ray, DVD) can't be shown there.
- **It stops on the TV** when you press `Q` or `⌃⌥Q`, close the video, or quit Beryl, and when the sleep timer is up.
- **The first time** macOS asks whether Beryl may look for devices in your network; it needs that for Chromecasts. Windows asks whether Beryl may be reached from your network, because the TV fetches the video from your computer. Both have to be in the same network. A VPN can get in the way.
- **Not possible:** comparing with the original, single pictures forward and back, and saving a picture while the TV shows the video; TVs that know neither AirPlay nor Chromecast (DLNA).

## Your phone as the remote

"Phone as Remote…", in the settings and in the Playback menu, shows a code. Scan it once with your phone's camera. A page opens in the phone's browser, and that is the remote: there is nothing to install.

- **Play and pause, jump, change the volume,** go to the next video or the one before. While a TV shows the video, the phone is the remote of the TV.
- **Choose a video** from the playlist or from the recent ones. Their names are on the phone then, and nothing else about them.
- **Send a link:** paste the address of a page with a video, and it plays or downloads on the computer, in the quality you choose.
- **Keep it at hand:** put the page on the home screen of the phone. On an iPhone that is "Add to Home Screen" behind the Share button, on Android in the menu of the browser.
- **It works while** Beryl is open on the computer and the phone is in the same network, not in a Wi-Fi for guests. Windows asks the first time whether Beryl may be reached from your network. While Beryl is [hidden](watching.md#hiding-beryl), the phone shows nothing of it and can do nothing.

## Who gets to know what

The video goes from your computer straight to the TV, and the phone talks straight to your computer, all within your own network. What the phone and Beryl tell each other is encrypted with a key that only the code tells. So whoever scans the code while it is on your screen gets in. "Remove", in the same place, shuts a phone out again. More in [Privacy](../privacy.md).
