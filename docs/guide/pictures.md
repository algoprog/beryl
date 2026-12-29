# Photos and other pictures

[Guide](../README.md) · before: [Saving, cutting and converting](saving.md) · next: [FlashVSR](flashvsr.md)

<img src="../pictures/photo.webp" width="600" alt="A picture of a hot-air balloon with a line across it: pixelated and soft on the left, restored and sharp on the right. Beside it the choices: Restore, the size, cleaning, and where to save it." />

Drop a picture on the window, or use "Enhance Pictures…" on the first page or in the File menu. Beryl makes it better with the same networks as videos and shows it before and after. The original stays as it is: what you save is a new file.

It takes JPEG, PNG, WebP, HEIC (photos of an iPhone), AVIF, TIFF and BMP.

## One picture

- **Restore** fills in what is pixelated. Faces stay pixelated, on purpose, as in videos.
- **Size:** as it is, 2× or 4× as wide and high, up to 100 megapixels. On a Mac with an Apple chip there is [FlashVSR](flashvsr.md), too: it draws the picture again with far more details, up to Full HD. That takes about a minute, and what it adds is made up.
- **Clean up** takes away noise, and the blocks and smears of files that were made very small.
- **Before and after:** the line follows the mouse. A click takes you close to that place; then drag to look around. One more click shows all of it again.
- **Save** it in the folder Pictures, next to the original or wherever you like, or copy it to paste it elsewhere. Beryl remembers what you chose for the next picture.

## Several, or a whole folder

Drop them together, or drop a folder: its pictures are taken, and those in the folders inside it. You choose once what is done with all of them, which kind of file they become, and whether they go next to the originals or into one folder. They are worked through in the list behind the button at the top right.

- Copies that Beryl has made are left out. With Restore alone, a picture with nothing pixelated in it gets no copy.
- Pictures among videos are left alone, because most of them are covers. If there is no video in the folder, its pictures are taken.
- At most 2,000 at a time.

From a script or in a terminal it goes with [`beryl enhance`](command-line.md#pictures).

## What stays as it was

- **Everything around a pixelated area.** With Restore alone, not one pixel changes anywhere else in a PNG.
- **Its kind:** a JPEG stays a JPEG, and a photo of an iPhone becomes one. All others become PNG, which loses nothing. For several you can choose one kind for all.
- **What belongs to it:** its colours (the ICC profile), what the camera has written into it, such as the date, the lens and the place (EXIF), and what is transparent. Only an HEIC loses its transparent parts, which photos don't have. A picture with 16 bits for each colour keeps them, in PNG.
- **Upright:** a photo that a camera has saved lying on its side is turned the right way.

> [!NOTE]
> The place where a photo was taken is still in the copy. Take it out before you give a photo to somebody who is not to know it.

Whatever Beryl fills in is a guess, in pictures as in videos. Never use it to identify a person or to read something: [Where Beryl guesses](good-to-know.md#where-beryl-guesses)
