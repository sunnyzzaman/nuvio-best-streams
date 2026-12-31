# Best Streams

A small plugin for the [Nuvio](https://github.com/NuvioMedia) apps. It asks four public add-ons, Torrentio, Meteor, TorrentsDB and Comet, and shows their links in one list, with the ones most likely to play without buffering first. It also runs selected providers of other plugin collections (Eclipsia, Scraply, Michat88, izlelan; see `manifest.json`) and puts their direct links that answered a check in the same list: many on Android, a few light ones on desktop, where the app runs all plugins on one thread.

**Address for Nuvio** (Settings > Plugins > "Plugin manifest URL"):

    https://sunnyzzaman.github.io/nuvio-best-streams/manifest.json

**Dual Audio**, a second plugin with its own tab: only files that name Hindi and at least one other language, sorted the same way.

    https://sunnyzzaman.github.io/nuvio-best-streams/dual/manifest.json

**Turn on "Group plugin providers by repository"** (Plugins), so that each plugin is one tab. The list fills while the sources answer.

**To make it the first tab after "All"**, also install this empty add-on (Addons > "Addon URL") and drag it above the other stream add-ons. It has no streams of its own; Nuvio orders the tabs by add-on name.

    https://sunnyzzaman.github.io/nuvio-best-streams/first/manifest.json

The same for the tab "Dual Audio", in second place:

    https://sunnyzzaman.github.io/nuvio-best-streams/dual/first/manifest.json

- "Smooth", "OK" and "May buffer" are estimates from the claimed number of seeds, the file size and the running time.
- It hosts no films and collects no data. It contacts Torrentio, Meteor, TorrentsDB, Comet, and TMDB or Wikidata (to look up the title). For direct links it loads the providers' own code from their collections; those contact their own sites, and izlelan's report to izlelan which titles have Turkish sound or subtitles.
- Not connected with Nuvio, Torrentio, Meteor, TorrentsDB or Comet. Only use it for content you are allowed to watch.
