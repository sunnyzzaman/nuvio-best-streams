# Best Streams

A small plugin for the [Nuvio](https://github.com/NuvioMedia) apps. It asks four public add-ons, Torrentio, Meteor, TorrentsDB and Comet, and shows their links in one list, with the ones most likely to play without buffering first.

**Address for Nuvio** (Settings > Plugins > "Plugin manifest URL"):

    https://sunnyzzaman.github.io/nuvio-best-streams/manifest.json

**To make it the first tab after "All"**, also install this empty add-on (Addons > "Addon URL") and drag it above the other stream add-ons. It has no streams of its own; Nuvio orders the tabs by add-on name.

    https://sunnyzzaman.github.io/nuvio-best-streams/first/manifest.json

- "Smooth", "OK" and "May buffer" are estimates from the claimed number of seeds, the file size and the running time.
- It hosts no films and collects no data. It contacts Torrentio, Meteor, TorrentsDB, Comet, and TMDB or Wikidata (to look up the title).
- Not connected with Nuvio, Torrentio, Meteor, TorrentsDB or Comet. Only use it for content you are allowed to watch.
