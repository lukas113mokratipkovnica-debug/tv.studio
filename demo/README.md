# Demo catalog

These folders define the original demo titles that ship with MILF Studios. Each folder
holds a `title.json` and English WebVTT captions. The videos, posters, and backdrops are
generated locally by `scripts/generate-demo-media.sh` (run by `scripts/bootstrap.sh`)
into `var/demo-build/`, then imported with `milf-studios-api import`.

All demo pictures, sound, and text were created for this project; no third-party media
is used. Each video shows its title card, a running timecode in the top-right corner,
and a moving ice-blue marker, so you can confirm that playback is advancing.
