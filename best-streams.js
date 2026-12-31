// Best Streams: a Nuvio plugin that merges Torrentio, Meteor, TorrentsDB and Comet and puts the stream most
// likely to play without buffering first.
//
// Nuvio runs this in QuickJS, not Node or a browser. Things that shaped the code (see docs/plugin.md):
//  - fetch() never rejects: a failed request gives ok=false, status=0.
//  - The app waits for every started request and timer before it shows anything, so a timeout made with
//    setTimeout would only make every search slower. There is none here on purpose.
//  - The app sorts results by name, so each name starts with an invisible key. direct.js uses the same key for the
//    links of other plugins; Nuvio shows both files' results in one tab, in the order of these keys.

var TORRENTIO = 'https://torrentio.strem.fun/sort=seeders';
var METEOR = 'https://meteorfortheweebs.midnightignite.me';
var TORRENTSDB = 'https://torrentsdb.com';
var COMET = 'https://comet.feels.legal';
var TMDB = 'https://api.themoviedb.org/3';
var WIKIDATA = 'https://query.wikidata.org/sparql';

var MAX_RESULTS = 40; // the sort key has room for 63
var MAX_PER_QUALITY = 15; // leaves room for 720p and 4K when a film has very many 1080p releases

// --- Ranking -------------------------------------------------------------------------------------
// needed   = file size / running time, in Mbit/s (at least MIN_MBPS, so tiny files get no bonus)
// expected = 0.5 Mbit/s per seeder (an assumption), but never more than a normal home connection gives
// headroom = expected / needed
// Smooth: headroom 2+ and 20+ seeders.  OK: headroom 1+ and 10+ seeders.  Otherwise: May buffer.
// Too small: cannot be the whole film in that quality (fakes, trailers, samples).
// Order: too small last, 3D before that, then label, then 1080p > 720p > 4K > 1440p > lower, then releases
// that list only dubbed audio (Hindi, then Bangla, then the rest), then headroom up to PLENTY, then most seeders. PLENTY keeps a tiny file from
// beating a well-seeded one when both have margin to spare. In "May buffer" the links with few seeders go last,
// and headroom comes before quality.
var MBPS_PER_SEEDER = 0.5;
var MAX_LINE_MBPS = 40;
var MIN_MBPS = 1.5;
var PLENTY = 4;
var SMOOTH_SEEDS = 20; // 8 of 9 starts with 4 to 16 claimed seeders failed (docs/plugin.md)
var OK_SEEDS = 10;
var FEW_SEEDS = 5; // of free films claiming fewer, most had none left
var SMALLEST_MBPS = { '4K': 0.3, '1440p': 0.3, '1080p': 0.3 }; // the smallest real free film has 0.8
var SMALLEST_MBPS_OTHER = 0.15;
var SHORT_FILM_SECONDS = 5 * 60; // assumed for "too small" when the running time is unknown
var DEFAULT_SECONDS = { movie: 110 * 60, series: 45 * 60 };
var QUALITY_ORDER = ['1080p', '720p', '4K', '1440p', 'SD', 'Unknown quality'];
var TYPICAL_MBPS = { '4K': 20, '1440p': 10, '1080p': 6, '720p': 3 }; // only when the size is unknown
var LABELS = ['Smooth', 'OK', 'May buffer', 'Too small'];
var TOO_SMALL = 3;

function mbps(bytes, seconds) {
  return (bytes * 8) / seconds / 1e6;
}

// knownSeconds is the title's running time, 0 when nobody told it.
function rate(item, type, knownSeconds) {
  var seconds = item.seconds || knownSeconds || DEFAULT_SECONDS[type];
  var needed = item.bytes ? mbps(item.bytes, seconds) : TYPICAL_MBPS[item.quality] || 2;
  var expected = Math.min(item.seeds * MBPS_PER_SEEDER, MAX_LINE_MBPS);
  item.headroom = expected / Math.max(needed, MIN_MBPS);
  // Compared with the title's time, not the file's own: a one-minute sample is honest about its minute.
  var smallest = SMALLEST_MBPS[item.quality] || SMALLEST_MBPS_OTHER;
  if (item.bytes && mbps(item.bytes, knownSeconds || SHORT_FILM_SECONDS) < smallest) item.tier = TOO_SMALL;
  // Without a known time this is a fake or a short film, and nobody can tell which.
  else if (item.bytes && mbps(item.bytes, knownSeconds || DEFAULT_SECONDS[type]) < smallest) item.tier = 2;
  else if (item.headroom >= 2 && item.seeds >= SMOOTH_SEEDS) item.tier = 0;
  else if (item.headroom >= 1 && item.seeds >= OK_SEEDS) item.tier = 1;
  else item.tier = 2;
}

function compare(a, b) {
  return (
    (a.tier === TOO_SMALL) - (b.tier === TOO_SMALL) ||
    a.is3d - b.is3d ||
    a.tier - b.tier ||
    (a.seeds < FEW_SEEDS) - (b.seeds < FEW_SEEDS) ||
    (a.tier < 2 ? QUALITY_ORDER.indexOf(a.quality) - QUALITY_ORDER.indexOf(b.quality) : 0) ||
    a.dubbed - b.dubbed ||
    Math.min(b.headroom, PLENTY) - Math.min(a.headroom, PLENTY) ||
    b.seeds - a.seeds ||
    (a.key < b.key ? -1 : 1)
  );
}

// --- Languages: only dubbed releases move down, never the film's original language ------------------
// The user's order for sound: the original, then Hindi, then Bangla.
var COUNTRIES = { // where the flag is not simply the language code
  en: 'GB US', ja: 'JP', ko: 'KR', zh: 'CN TW HK', cn: 'CN HK TW', es: 'ES MX', pt: 'PT BR', da: 'DK', sv: 'SE', nb: 'NO',
  cs: 'CZ', el: 'GR', uk: 'UA', he: 'IL', ar: 'SA', fa: 'IR', vi: 'VN', et: 'EE', sr: 'RS', sl: 'SI', ms: 'MY',
  hi: 'IN', ta: 'IN', te: 'IN', ml: 'IN', kn: 'IN', bn: 'IN BD', pa: 'IN', mr: 'IN',
};

function flagsOf(language) {
  return (COUNTRIES[language] || language.toUpperCase()).split(' ').map(function (country) {
    return String.fromCodePoint(country.charCodeAt(0) + 0x1f1a5, country.charCodeAt(1) + 0x1f1a5);
  });
}

// Words for a language in a release's name. Flags are less sure: Torrentio's often stand for subtitles.
var WORDS = {
  hi: /\b(hindi|hin)\b/gi, en: /\b(english|eng)\b/gi, bn: /\b(bangla|bengali)\b/gi, ta: /\b(tamil|tam)\b/gi, te: /\b(telugu|tel)\b/gi,
  ml: /\b(malayalam|mal)\b/gi, kn: /\b(kannada|kan)\b/gi, pa: /\bpunjabi\b/gi, mr: /\bmarathi\b/gi, gu: /\bgujarati\b/gi,
  ko: /\b(korean|kor)\b/gi, ja: /\b(japanese|jap|jpn)\b/gi, zh: /\b(chinese|chi|mandarin|cantonese)\b/gi, cn: /\b(chinese|chi|mandarin|cantonese)\b/gi,
  es: /\b(spanish|spa)\b/gi, fr: /\b(french|fre)\b/gi, de: /\b(german|ger)\b/gi, it: /\b(italian|ita)\b/gi, tr: /\b(turkish|tur)\b/gi,
  ru: /\b(russian|rus)\b/gi, th: /\bthai\b/gi, pt: /\b(portuguese|por)\b/gi,
};
var INDIAN = ['hi', 'bn', 'ta', 'te', 'ml', 'kn', 'pa', 'mr', 'gu'];
// "English Subs" and "Sub (Rus Eng)" are no sound; "ESub" names no language here.
var SUBTITLES = /\b(english|eng|hindi|hin)[\s._-]*(soft|hard|hc)?[\s._-]*sub(title)?(s|bed)?\b|\bsub(title)?s?\b[\s._:]*(\([^)]*\)|\[[^\]]*\]|((rus|ukr|eng|english|hin|hindi)\b[\s.,+\/&]*)+)/gi;

// Does the release's name say that it has this sound? Words of the film's own title do not count.
function names(item, language, title) {
  var words = (item.torrent + ' ' + item.file).replace(/_/g, ' ').replace(SUBTITLES, ' ');
  return Boolean(WORDS[language]) && addsNews(WORDS[language], words, title.names);
}

// 0: original, English, several languages or nothing said. Only dubbed: 1 Hindi, 2 Bangla, 3 anything else.
var ANY_INDIAN = /\b(hindi|hin|bangla|bengali|tamil|tam|telugu|tel|malayalam|mal|kannada|kan|punjabi|marathi|gujarati)\b/i;
var OTHER_INDIAN = /\b(tamil|telugu|malayalam|kannada|punjabi|marathi|gujarati|bangla|bengali)\b/i;
function dubRank(item, title) {
  var original = title.language;
  function has(language) { return flagsOf(language).some(function (flag) { return item.flags.indexOf(flag) >= 0; }); }
  if (item.severalLanguages) return 0;
  if (!item.flags.length) { // "Tamil HQ HDRip" without a flag
    if (!original || !ANY_INDIAN.test((item.torrent + ' ' + item.file).replace(/_/g, ' ')) || names(item, 'en', title) || names(item, original, title)) return 0;
    var spoken = INDIAN.filter(function (language) { return names(item, language, title); });
    return !spoken.length ? 0 : spoken.indexOf('hi') >= 0 ? 1 : spoken.indexOf('bn') >= 0 ? 2 : 3;
  }
  if (has('en') || (original && has(original))) return 0;
  var words = (item.torrent + ' ' + item.file).replace(/_/g, ' ');
  // The Indian flag stands for every language of India, so the name decides when it says more.
  if (/\bhindi\b/i.test(words) || (has('hi') && !OTHER_INDIAN.test(words))) return 1;
  return /\b(bangla|bengali)\b/i.test(words) || item.flags.indexOf(flagsOf('bd')[0]) >= 0 ? 2 : 3;
}

// --- The second tab, "Dual Audio" (dual/manifest.json): files with Hindi and at least one other language ------
// The same file runs there under an id with "dual~" and shows only such releases.
function isDualTab() { return typeof SCRAPER_ID !== 'undefined' && /(^|:)(later~)?dual~/.test(String(SCRAPER_ID)); }

// Sets item.dual and the words for it. 3: Hindi with English or the film's own language, 2: Hindi with another language,
// 1: only the add-on's list of sounds says so, 0: no.
var LANGUAGE_NAMES = { en: 'English', bn: 'Bangla', ta: 'Tamil', te: 'Telugu', ml: 'Malayalam', kn: 'Kannada', pa: 'Punjabi', mr: 'Marathi', gu: 'Gujarati',
  ko: 'Korean', ja: 'Japanese', zh: 'Chinese', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', tr: 'Turkish', ru: 'Russian', th: 'Thai', pt: 'Portuguese' };
function readDual(item, title) {
  var original = title.language === 'cn' ? 'zh' : title.language;
  if (names(item, 'hi', title)) {
    var others = Object.keys(LANGUAGE_NAMES).filter(function (language) { return names(item, language, title); });
    if (!others.length && item.severalLanguages) others = [original === 'hi' || !LANGUAGE_NAMES[original] ? 'en' : original]; // "Dual Audio Hindi"
    if (!others.length) return;
    var known = ['en', original].filter(function (language, n, all) { return others.indexOf(language) >= 0 && all.indexOf(language) === n; });
    item.dual = known.length ? 3 : 2;
    item.dualText = 'Hindi + ' + (known.length ? known : others.slice(0, 1)).map(function (language) { return LANGUAGE_NAMES[language]; }).join(' + ');
    return;
  }
  // The Indian flag stands for every language of India, so a name with Tamil only is no sign of Hindi.
  var india = flagsOf('in')[0];
  if (item.sounds.indexOf(india) < 0 || INDIAN.some(function (language) { return names(item, language, title); })) return;
  if (!item.sounds.some(function (flag) { return flag !== india; })) return;
  item.dual = 1;
  item.dualText = 'probably Hindi' + (item.sounds.indexOf(flagsOf('gb')[0]) >= 0 ? ' + English' : ' and others');
}

// --- Reading one add-on result --------------------------------------------------------------------
var UNITS = { K: 1024, M: 1048576, G: 1073741824, T: 1099511627776 };
var VIDEO = /\.(mkv|mp4|m4v|avi|mov|wmv|webm|ts|m2ts|mts|mpe?g|m2v|vob|flv|f4v|ogv|ogm|divx|3gp|asf|rmvb?)$/i;
var NOT_VIDEO = /\.(iso|img|rar|zip|7z|exe|msi|scr|lnk|bat|cmd|js|vbs|jar|apk|dmg|pdf|epub|srt|nfo|txt)\s*$/i; // for torrent names
var SAMPLE = /^sample(-|$)|[\s._\-(\[]sample\W?$/i;
var SURELY_SAMPLE = /^sample(-|$)|-sample\W?$/i;
var LARGEST_SAMPLE = 200 * UNITS.M; // a larger "Free.Sample" is a film with that word in its title
// Filmed in a cinema, or a leaked preview copy.
var CAMERA_COPY = /\b((hd|hq)[\s.-]?cam(-?rip)?|cam-?rip|hd-?ts(-?rip)?|ts-?rip|tele-?sync|tele-?cine|hd-?tc|p-?dvd(rip)?|pre-?dvd(rip)?|(dvd|bd|web|hd)-?scr(eener|rip)?)\b/i;
var CAMERA_TAG = /(^|[\s._\-\[(])(CAM|TS|TC|SCR|SCREENER|WORKPRINT)(?=$|[\s._\-\])])/; // capitals only
var CAMERA_TAG_ANY_CASE = /(^|[\s._\-\[(])(cam|scr|screener|workprint)(?=$|[\s._\-\])])/i;
var THREE_D = /\b(3d|bd3d|h-?sbs|half-?sbs|half-?ou|overunder|mvc)\b|3Д/i;

function qualityOf(text) {
  if (/2160p|\b4k\b/i.test(text)) return '4K';
  if (/1440p/i.test(text)) return '1440p';
  if (/1080[pi]|1920x1080/i.test(text)) return '1080p';
  if (/720p|1280x720/i.test(text)) return '720p';
  if (/\buhd\b/i.test(text)) return '4K';
  if (/\b(576|540|480|360)p|xvid|divx|dvd|\bsd\b/i.test(text)) return 'SD';
  return null;
}

// The short tags are also words in titles ("Cam", "The Screener"), so they count only after the year. Without a
// year they count in capitals, and not as the first word ("CAM", "THE SCREENER"). Mixed case is for films:
// "S02E03.Cam.and.Mitch". In "[2018] Cam" the word after the year is the title.
function isCameraCopy(label, names, type) {
  if (CAMERA_COPY.test(label + ' ' + names.join(' ')) || CAMERA_TAG_ANY_CASE.test(label) || CAMERA_TAG.test(label)) return true;
  return names.some(function (name) {
    var text = name.replace(/(?:video|mpeg-?2)[\s._-]ts\b/gi, ''); // a DVD folder or a TV recording, not a telesync
    var year = /\b(19|20)\d\d\b/.exec(text);
    if (!year) return CAMERA_TAG.test(text.replace(/^\W*(?:the\W+)?\w+/i, ''));
    var tail = text.slice(year.index + 4);
    if (CAMERA_TAG.test(tail)) return true;
    if (/^\s*[\[(]$/.test(text.slice(0, year.index))) tail = tail.replace(/^[\])\s._-]*[^\s._-]+/, '');
    return type === 'movie' && CAMERA_TAG_ANY_CASE.test(tail);
  });
}

// Numbers that cannot be true count as unknown.
function sane(value, max) {
  return typeof value === 'number' && value > 0 && value <= max ? value : 0;
}

// Gives null for an entry that is no torrent, and UNUSABLE for a torrent that is never offered.
var UNUSABLE = 'unusable';

function readStream(stream, source, type) {
  if (!stream || typeof stream !== 'object') return null;
  var hash = String(stream.infoHash || '').trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(hash)) return null; // for example Meteor's "Donate" entry

  var hints = stream.behaviorHints || {};
  var label = String(stream.name || '');
  var text = String(stream.title || stream.description || '');
  var lines = text.split('\n');
  var file = String(hints.filename || '').trim();
  if (source === 'Comet') {
    // Its first line is "📄 name", which is the torrent's name or a file's. The file name field can have lost its dots.
    lines[0] = lines[0].replace(/^📄\s*/, '').trim();
    file = VIDEO.test(file) ? file : VIDEO.test(lines[0]) ? lines[0] : '';
    label += ' ' + ((/⭐([^|\n]*)/.exec(text) || [])[1] || ''); // the kind of copy, for example CAM
  }
  var fileName = file.replace(VIDEO, '');
  // The first line of Torrentio and TorrentsDB is the torrent's name; Meteor gives it as folderName for packs.
  var torrent = String((source === 'Meteor' ? hints.folderName : lines[0]) || fileName);
  var size = /💾\s*([\d.,]+)\s*([KMGT])i?B/.exec(text);
  // Per file whenever the add-on knows the file. Meteor's folderSize (whole pack) is not used.
  var bytes = sane(hints.videoSize, UNITS.T) || (size ? sane(Number(size[1].replace(',', '.')) * UNITS[size[2]], UNITS.T) : 0);
  if ((file && !VIDEO.test(file)) || NOT_VIDEO.test(torrent)) return UNUSABLE;
  if (SAMPLE.test(fileName) && (bytes <= LARGEST_SAMPLE || SURELY_SAMPLE.test(fileName))) return UNUSABLE;
  var names = [torrent.replace(/_/g, ' '), fileName.replace(/_/g, ' ')];
  if (isCameraCopy(label, names, type)) return UNUSABLE;
  var release = names.join(' ');

  var seeds = typeof hints.seeders === 'number' ? hints.seeders : Number((/(?:👤|👥)\s*(\d+)/.exec(text) || [])[1]);
  var flags = lines
    .filter(function (line) { return line.indexOf('💬') < 0; }) // that line lists subtitle languages
    .join(' ')
    .match(/(\uD83C[\uDDE6-\uDDFF]){2}/g) || [];

  // Meteor's line with 🌐 and Comet's with 🌎 list the sound. Torrentio mixes sound and subtitles.
  var sounds = lines.filter(function (line) { return /^\s*(🌐|🌎)/.test(line); }).join(' ').match(/(\uD83C[\uDDE6-\uDDFF]){2}/g) || [];

  return {
    sounds: sounds,
    dual: 0,
    hash: hash,
    index: Number.isInteger(stream.fileIdx) && stream.fileIdx >= 0 && stream.fileIdx < 100000 ? stream.fileIdx : null,
    file: file,
    torrent: torrent,
    seeds: Math.floor(sane(seeds, 100000)),
    bytes: bytes,
    seconds: hints.duration > 60 && hints.duration < 36000 ? hints.duration : 0,
    quality: qualityOf(label) || qualityOf(release) || 'Unknown quality',
    is3d: THREE_D.test(label + ' ' + release) ? 1 : 0,
    flags: flags,
    severalLanguages: /\b(multi|dual)\b/i.test(release),
  };
}

// --- Words of the title itself say nothing about the torrent ----------------------------------------
function simple(words) { return ' ' + words.toLowerCase().replace(/[\s.,:;'"!?&+()\[\]\-–—]+/g, ' ').trim() + ' '; }

// Does the pattern find something that is not part of the title? ownTitle: the titles from TMDB, '' if unknown.
function addsNews(pattern, words, ownTitle) {
  return (words.match(pattern) || []).some(function (found) { return simple(ownTitle).indexOf(simple(found)) < 0; });
}

// --- Episodes: only offer a file that is shown to be the requested one -----------------------------
// Every episode marker in the text, as [season, first, last]. season is null in "Episode 5" or "E05".
function episodeMarkers(name) {
  var text = name.replace(/_/g, ' ');
  var found = [];
  function add(season, first, last) {
    // "S02E03-480" is not 478 episodes
    found.push([season, +first, last > +first && last - first <= 50 ? +last : +first]);
  }
  var match;
  // The range in "S02E03-05" must not be the start of "-10bit", "-4K" or "-720p".
  var full = /\bs(\d{1,2})[\s._-]*ep?(\d{1,4})(?!\d)((?:[\s._]*[-+&]?[\s._]*ep?\d{1,4}(?!\d)|-\d{1,3}(?![\da-z]|[\s._-]*bit))*)/gi;
  while ((match = full.exec(text))) add(+match[1], match[2], (match[3].match(/\d+/g) || []).pop());
  var cross = /(?:^|[^\dx])(\d{1,2})x(?!26[45])(\d{2,3})(?:-(?:\d{1,2}x)?(\d{2,3})(?![\da-z]|[\s._-]*bit))?(?!\d)/gi;
  while ((match = cross.exec(text))) add(+match[1], match[2], match[3]);
  var words = /\b(?:season|series)[\s._-]*(\d{1,2})[\s._,-]*ep(?:isode)?[\s._-]*(\d{1,3})\b/gi;
  while ((match = words.exec(text))) add(+match[1], match[2]);
  if (!found.length) {
    var bare = /(?:\be(?:p|pisode)?[\s._]*|\s-\s)(?!(?:19|20)\d\d)(\d{1,4})(?=$|[\s._\-\[(v])/gi;
    while ((match = bare.exec(text))) add(null, match[1]);
  }
  return found;
}

var NUMERAL = /(?:[^\s._-]{1,30}[\s._-]{1,3})?\b(?:II|III|IV)\b/g; // with the word before it: "Show II"

// The seasons a name mentions. -1 stands for one that is not clear, so it never matches.
function seasonNames(name, ownTitle) {
  var seasons = [];
  function note(all, first, last) {
    seasons.push(+first);
    if (/^\d+$/.test(last)) seasons.push(+last); // "Seasons 1-3"
    return ' ';
  }
  var rest = name.replace(/_/g, ' ')
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)[\s._-]+season\b/gi, function (all, number) { return note(all, number); })
    .replace(/\b(?:s|(?:seasons?|series)[\s._-]?)(\d{1,2})(?:-(\d{1,2}))?\b/gi, note);
  // "Final Season", "Part 2", "Show II", but not "World War II in Colour"
  if (/\bseasons?\b|\b(?:part|cour)[\s._-]?\d/i.test(rest) || addsNews(NUMERAL, rest, ownTitle)) seasons.push(-1);
  return seasons;
}

// Many anime releases count through all seasons: "Show - 28" can be season 2, episode 3. TMDB's episode
// counts tell the number. Without complete counts there is none, and such files are not offered.
function absoluteNumber(seasons, season, episode) {
  var counts = {};
  (Array.isArray(seasons) ? seasons : []).forEach(function (s) { counts[s.season_number] = s.episode_count; });
  if (season < 2 || !(episode <= counts[season])) return null;
  var number = episode;
  for (var before = 1; before < season; before++) {
    if (!(counts[before] > 0)) return null;
    number += counts[before];
  }
  return number;
}

function isRequestedEpisode(item, season, episode, absolute, ownTitle) {
  function covers(marker) {
    if (marker[0] === null) {
      var named = seasonNames(item.torrent + ' ' + item.file, ownTitle);
      if (!named.length && marker[1] === absolute && marker[2] === absolute) return true;
      if (named.length ? !named.every(function (s) { return s === season; }) : season !== 1) return false;
    } else if (marker[0] !== season) return false;
    return episode >= marker[1] && episode <= marker[2];
  }
  var inFile = item.index === null ? [] : episodeMarkers(item.file);
  if (inFile.length) return inFile.every(covers);
  // No usable file name: the torrent itself must be exactly this one episode.
  var inTorrent = episodeMarkers(item.torrent);
  return inTorrent.length === 1 && inTorrent[0][1] === inTorrent[0][2] && covers(inTorrent[0]);
}

// --- Film collections: without a file number the app picks the file itself, which would be a guess -----
var COLLECTION = [
  /\b(?:duo|di|tri|tetra|quadri|penta|hexa|octa)log[yi\u00ed]|\bbox[\s-]?sets?\b|\bfilmograph|\banthology\b|\bcomplete (?:\w+ )?collection\b/gi,
  /трилоги|антологи|коллекци|\d\s*фильм/gi,
  /(?:^|[\s(\[])1\s?(?:-\s?(?:[2-9]|[12]\d)|[,&+]\s?2)(?=$|[\s,.&+)\]])/g, // "1-3", "1, 2", "1 & 2"
  /\bI\s?[-,&+\s]\s?(?:II|III|IV|VI*)\b/g,
  /\b\d{1,2}[\s-]*(?:(?:movies|films)\b|(?:movie|film)[\s-]*(?:pack|collection|set)\b)/gi, // "All 24 Movies", "8-Film Collection"
];
var MAYBE_COLLECTION = /\b(?:complete|collection|saga|pack)\b/gi; // also in titles: "The Wolf Pack 2015"

function isCollection(name, ownTitle) {
  var text = name.replace(/_/g, ' ').replace(/\.(?!\d)/g, ' ').replace(/(\D)\.(?=\d)/g, '$1 ')
    .replace(/(^|\D)([257]) 1\b/g, '$1$2.1') // sound: "DTS 5 1 - 2 Audio"
    .replace(/criterion collection/i, ''); // a publisher of single films
  if (COLLECTION.some(function (pattern) { return addsNews(pattern, text, ownTitle); })) return true;
  var years = /\b((?:19|20)\d\d)\s?[-–—]\s?((?:19|20)\d\d)\b/.exec(text);
  // "1917 - 2019 - 1080p" is a title and its year, "1962-2015 Films 1080p" is not.
  if (years && years[1] < years[2] && simple(ownTitle).indexOf(' ' + years[1] + ' ') < 0 &&
    !/^[\s(\[]*\d{4}\s?[-–—]\s?\d{4}[\s)\]\-–—]*(?:\d|$)/.test(text)) return true;
  return addsNews(MAYBE_COLLECTION, text.split(/\b(?:19|20)\d\d\b/).pop(), ownTitle); // only after the year, if there is one
}

// --- Merging ---------------------------------------------------------------------------------------
function fillGaps(kept, other) {
  if (kept.quality === 'Unknown quality') kept.quality = other.quality;
  kept.is3d = Math.max(kept.is3d, other.is3d);
  if (other.dual > kept.dual) { kept.dual = other.dual; kept.dualText = other.dualText; }
  if (!kept.flags.length) {
    kept.flags = other.flags;
    kept.severalLanguages = other.severalLanguages;
  }
}

function merge(items, mayHoldOtherFilms) {
  var torrents = {}; // hash -> { seeds, files: { file number -> item }, whole: item without a file number }
  items.forEach(function (item) {
    var torrent = torrents[item.hash] || (torrents[item.hash] = { seeds: 0, files: {}, whole: null });
    torrent.seeds = Math.max(torrent.seeds, item.seeds);
    var kept = item.index === null ? torrent.whole : torrent.files[item.index];
    if (kept) {
      kept.bytes = kept.bytes || item.bytes;
      kept.seconds = kept.seconds || item.seconds;
      fillGaps(kept, item);
    } else if (item.index === null) torrent.whole = item;
    else torrent.files[item.index] = item;
  });

  var merged = [];
  Object.keys(torrents).forEach(function (hash) {
    var torrent = torrents[hash];
    var files = Object.keys(torrent.files).map(function (index) { return torrent.files[index]; });
    // When one add-on knows the exact file, the entry without a file number only adds missing facts.
    if (files.length && torrent.whole) files.forEach(function (file) { fillGaps(file, torrent.whole); });
    if (!files.length) files = [torrent.whole];
    // Two files of the same quality in one torrent: the smaller one is a sample or a reduced copy. In a film
    // collection it can be another film, so both stay.
    if (!files.some(function (file) { return mayHoldOtherFilms(file.torrent); })) {
      files = files.filter(function (file) {
        return !files.some(function (other) {
          return other.quality === file.quality && other.is3d === file.is3d && file.bytes > 0 &&
            (other.bytes > file.bytes || (other.bytes === file.bytes && other.index < file.index));
        });
      });
    }
    files.forEach(function (file) {
      file.seeds = torrent.seeds;
      file.key = hash + (file.index === null ? '' : '/' + file.index);
      merged.push(file);
    });
  });
  return merged;
}

function median(numbers) {
  var sorted = numbers.slice().sort(function (a, b) { return a - b; });
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
}

// --- Network ---------------------------------------------------------------------------------------
async function getText(url, headers) {
  var response = await fetch(url, { headers: headers || {} });
  if (!response.ok) throw new Error(response.status ? 'HTTP ' + response.status : 'no connection');
  var text = await response.text();
  if (isTooDeep(text)) throw new Error('unreadable answer');
  return text;
}

// Reading JSON with thousands of nested brackets crashes the app's JavaScript engine, and the app with it.
// Real answers have fewer than 10 levels.
function isTooDeep(text) {
  var depth = 0;
  for (var i = 0; i < text.length; i++) {
    var c = text[i];
    if (c === '"') { // brackets inside a text do not count: jump to its end
      do {
        i = text.indexOf('"', i + 1);
      } while (i > 0 && isEscaped(text, i));
      if (i < 0) return false;
    } else if (c === '[' || c === '{') {
      if (++depth > 50) return true;
    } else if (c === ']' || c === '}') depth--;
  }
  return false;
}

function isEscaped(text, at) {
  var start = at;
  while (text[start - 1] === '\\') start--;
  return (at - start) % 2 === 1;
}

async function getJson(url, headers) {
  var text = await getText(url, headers);
  try {
    return JSON.parse(text) || {};
  } catch (error) {
    throw new Error('unreadable answer'); // the original message can quote the answer
  }
}

// The app cuts every answer at 1 MB and marks the cut. The complete entries before it are still good.
function parseStreams(text) {
  var cut = text.lastIndexOf('...[truncated]');
  if (cut < 0) return JSON.parse(text).streams;
  for (var tries = 0; tries < 20; tries++) {
    cut = text.lastIndexOf('},{', cut - 1);
    if (cut < 0) break;
    try {
      return JSON.parse(text.slice(0, cut + 1) + ']}').streams;
    } catch (error) {
      // that "},{" was inside a text; try the one before
    }
  }
  throw new Error('unreadable answer');
}

function readAll(source, streams, type) {
  var torrents = streams.map(function (s) { return readStream(s, source, type); }).filter(Boolean);
  var items = torrents.filter(function (item) { return item !== UNUSABLE; });
  return { source: source, items: items, unusable: torrents.length - items.length };
}

async function askAddon(source, base, path, type) {
  try {
    var streams = parseStreams(await getText(base + '/stream/' + path + '.json'));
    if (!Array.isArray(streams)) throw new Error('unexpected answer');
    return isDualTab() ? { source: source, streams: streams } : readAll(source, streams, type);
  } catch (error) {
    console.error('Best Streams: ' + source + ' failed: ' + error.message);
    return { source: source, items: [], unusable: 0, failed: true };
  }
}

// --- TMDB number -> IMDb id -------------------------------------------------------------------------
// The app gives plugins its TMDB key for this. The key belongs in this one address and nowhere else: never
// in a row, a message or the log.
async function askTmdb(tmdbId, type) {
  var key = typeof TMDB_API_KEY === 'string' ? TMDB_API_KEY.trim() : '';
  if (!key) throw new Error('no key');
  var details = await getJson(TMDB + (type === 'movie' ? '/movie/' : '/tv/') + tmdbId +
    '?api_key=' + encodeURIComponent(key) + '&append_to_response=external_ids');
  var imdbId = (details.external_ids || {}).imdb_id || details.imdb_id;
  var minutes = type === 'movie' ? details.runtime : (details.episode_run_time || [])[0];
  return {
    imdbId: /^tt\d+$/.test(imdbId) ? imdbId : null,
    seconds: minutes > 0 ? minutes * 60 : 0,
    names: [details.title, details.original_title, details.name, details.original_name].filter(Boolean).join(' / '),
    language: /^[a-z]{2}$/.test(details.original_language) ? details.original_language : '',
    seasons: details.seasons,
  };
}

async function askWikidata(tmdbId, type) {
  var query = 'SELECT ?i WHERE { ?x wdt:' + (type === 'movie' ? 'P4947' : 'P4983') + ' "' + tmdbId + '"; wdt:P345 ?i }';
  var answer = await getJson(WIKIDATA + '?format=json&query=' + encodeURIComponent(query), { 'User-Agent': 'BestStreams/1.2' });
  // A refusal can also come as a normal answer (HTTP 200) without results.
  if (!answer.results || !Array.isArray(answer.results.bindings)) throw new Error('answer without results');
  var ids = answer.results.bindings
    .map(function (row) { return row.i.value; })
    .filter(function (id, n, all) { return /^tt\d+$/.test(id) && all.indexOf(id) === n; });
  return ids.length === 1 ? ids[0] : null; // two different ids: better no list than the wrong film
}

function onlyId(imdbId) {
  return { imdbId: imdbId, seconds: 0, names: '', language: '', seasons: [] };
}

// Asks TMDB, and Wikidata only when TMDB does not give the id. One request each at most.
// imdbId is null for a title without a known id. Throws when nobody answers.
async function findTitle(tmdbId, type) {
  var title = onlyId(null);
  try {
    title = await askTmdb(tmdbId, type);
  } catch (error) {
    console.warn('Best Streams: TMDB lookup failed: ' + error.message);
  }
  if (!title.imdbId) title.imdbId = await askWikidata(tmdbId, type);
  return title;
}

// The same torrent, but another file of it than the others name: one of them is wrong, so the new one stays out.
function sameFiles(items, others) {
  var files = {};
  others.forEach(function (item) { if (item.index !== null) (files[item.hash] = files[item.hash] || []).push(item.index); });
  return items.filter(function (item) {
    return item.index === null || !files[item.hash] || files[item.hash].indexOf(item.index) >= 0;
  });
}

// Comet only adds what the others lack. Without a file number the app plays the largest file of the torrent, and
// Comet then often names just one file of it, so such an entry could start another film or episode.
function onlySure(items, others, type) {
  var numbered = {};
  others.forEach(function (item) { if (item.index !== null) numbered[item.hash] = true; });
  return items.filter(function (item) {
    return !numbered[item.hash] && (item.index !== null || (type === 'movie' && !item.file));
  });
}

function areDown(names) {
  var last = names[names.length - 1];
  return (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + last + ' are' : last + ' is') + ' not working right now';
}

// --- Output ----------------------------------------------------------------------------------------
// 3 bits each for the group, the quality, the language and the kind (0 direct, 1 torrent), then 6 bits for the place in
// this list. The first four follow compare(), so that a checked direct link stands before the torrents of its quality.
function sortKey(item, position) {
  function bits(value, count) { return ('000000' + value.toString(2)).slice(-count); }
  var special = item.tier === TOO_SMALL ? 5 : item.is3d ? 4 : 0;
  var quality = item.tier < 2 ? QUALITY_ORDER.indexOf(item.quality) : item.seeds < FEW_SEEDS ? 7 : 6;
  return (bits(special || item.tier, 3) + (special ? '000000' : bits(quality, 3) + bits(item.dubbed, 3)) + bits(1, 3) + bits(position, 6))
    .replace(/0/g, '\u200b').replace(/1/g, '\ufeff');
}

function sizeText(bytes) {
  if (!bytes) return 'size unknown';
  return bytes >= UNITS.G ? (bytes / UNITS.G).toFixed(1) + ' GB' : Math.round(bytes / UNITS.M) + ' MB';
}

function oneLine(text) {
  var clean = text
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\[(?=object)/g, '('); // the app hides a text that contains "[object"
  return Array.from(clean).slice(0, 100).join('').trim(); // whole characters, so no emoji is cut in half
}

function toResult(item, position) {
  return {
    name: sortKey(item, position) + LABELS[item.tier] + ' · ' + item.quality + (item.is3d ? ' 3D' : '') + ' · ' + (isDualTab() ? item.dualText + ' · ' : '') +
      item.seeds + (item.seeds === 1 ? ' seed' : ' seeds') + ' · ' + sizeText(item.bytes),
    // The app prints "quality • size • language" under the name. The name has those facts already, so
    // the second line shows which release it is.
    quality: oneLine(item.file || item.torrent),
    language: item.flags.join(' '),
    url: 'torrent://' + item.key,
    infoHash: item.hash,
    seeders: item.seeds,
  };
}

// The app drops a plugin's error text, so a problem is shown as one row. Its address is not a valid
// torrent, which makes the app show the row but never play it.
function problem(message) {
  if (isDualTab()) return []; // Best Streams says it already
  console.error('Best Streams: ' + message);
  return [{ name: '\ufeff'.repeat(18) + 'Problem: ' + message, url: 'torrent://none' }]; // last, below any direct links
}

// The laptop app runs all plugins on one thread, so work for the second tab holds up the first. It therefore reads only torrents for which
// one of the sources mentions Hindi, several languages or India (seeds and file numbers then still come from both).
var MAYBE_DUAL = /hindi|\bhin\b|dual|multi|\uD83C\uDDEE\uD83C\uDDF3/i;
function readDualOnly(answers, type) {
  function hash(stream) { return stream && typeof stream === 'object' ? String(stream.infoHash || '').trim().toLowerCase() : ''; }
  var wanted = {};
  answers.forEach(function (answer) {
    (answer.streams || []).forEach(function (stream) {
      if (!hash(stream) || wanted[hash(stream)]) return;
      var hints = stream.behaviorHints || {};
      if (MAYBE_DUAL.test([stream.title, stream.description, hints.filename, hints.folderName].join(' ').replace(/_/g, ' '))) wanted[hash(stream)] = true;
    });
  });
  return answers.map(function (answer) {
    return answer.streams ? readAll(answer.source, answer.streams.filter(function (stream) { return wanted[hash(stream)]; }), type) : answer;
  });
}

// "later~" in the id, only on the laptop: its app runs all plugins on one thread and needs about 1 s of it to hand over the answers for a
// popular film. The torrents of Best Streams get that time for themselves. The same in direct.js.
function waitForFirst() {
  var wait = typeof SCRAPER_ID !== 'undefined' && /(^|:)later~/.test(String(SCRAPER_ID)) && typeof setTimeout === 'function';
  return wait ? new Promise(function (done) { setTimeout(done, 2500); }) : null;
}

async function getStreams(id, mediaType, season, episode) {
  var type = mediaType === 'movie' ? 'movie' : 'series';
  if (type === 'series' && (season == null || episode == null)) return [];

  await waitForFirst();
  var given = /^(?:tmdb:)?(tt\d+|\d+)/.exec(String(id).trim());
  if (!given) return problem('this title has no TMDB or IMDb number. Use the Torrentio or Meteor list.');
  var title = onlyId(given[1]);
  if (given[1].indexOf('tt') !== 0) {
    try {
      title = await findTitle(given[1], type);
    } catch (error) {
      console.warn('Best Streams: Wikidata lookup failed: ' + error.message);
      return problem('the title lookup is not working right now. Use the Torrentio or Meteor list, or refresh later.');
    }
    if (!title.imdbId) return problem('this title could not be matched to IMDb. Use the Torrentio or Meteor list.');
  }

  var path = type === 'movie' ? 'movie/' + title.imdbId : 'series/' + title.imdbId + ':' + season + ':' + episode;
  // The second tab asks two only: they had all 34 such releases of our test film, and the servers refuse when asked too often.
  var none = { source: '', items: [] };
  var answers = await Promise.all([askAddon('Meteor', METEOR, path, type), askAddon('Torrentio', TORRENTIO, path, type),
    isDualTab() ? none : askAddon('TorrentsDB', TORRENTSDB, path, type), isDualTab() ? none : askAddon('Comet', COMET, path, type)]);
  if (isDualTab()) answers = readDualOnly(answers, type);
  var down = [answers[1], answers[0], answers[2], answers[3]].filter(function (a) { return a.failed; }).map(function (a) { return a.source; });
  if (down.length === answers.length) return problem(areDown(down) + '. Wait a few minutes, then refresh.');

  season = Number(season);
  episode = Number(episode);
  var absolute = type === 'series' ? absoluteNumber(title.seasons, season, episode) : null;
  var found = answers[0].items.concat(answers[1].items);
  found = found.concat(sameFiles(answers[2].items, found));
  found = found.concat(onlySure(answers[3].items, found, type));
  var items = found.filter(function (item) {
    if (type === 'series') return isRequestedEpisode(item, season, episode, absolute, title.names);
    return item.index !== null || !isCollection(item.torrent, title.names);
  });
  if (found.length && !items.length) {
    return problem('the links that were found could not be confirmed as this ' + (type === 'movie' ? 'film' : 'episode') +
      '. Look in the Torrentio and Meteor lists.');
  }

  // Running time: TMDB's (not for specials, which have any length), else the middle one Meteor measured.
  var knownSeconds = (type === 'series' && season === 0 ? 0 : title.seconds) ||
    median(items.map(function (i) { return i.seconds; }).filter(Boolean));
  if (isDualTab()) items.forEach(function (item) { readDual(item, title); });
  var ranked = merge(items, function (torrent) {
    return type === 'movie' && isCollection(torrent, title.names);
  }).filter(function (item) { return item.seeds > 0 && (!isDualTab() || item.dual); });
  ranked.forEach(function (item) {
    item.dubbed = isDualTab() ? 3 - item.dual : dubRank(item, title);
    rate(item, type, knownSeconds);
  });
  ranked.sort(compare);
  var perQuality = {};
  ranked = ranked.filter(function (item) {
    perQuality[item.quality] = (perQuality[item.quality] || 0) + 1;
    return perQuality[item.quality] <= MAX_PER_QUALITY;
  }).slice(0, MAX_RESULTS);

  console.log((isDualTab() ? 'Dual Audio: ' : 'Best Streams: ') + title.imdbId + ' Meteor ' + answers[0].items.length + ', Torrentio ' +
    answers[1].items.length + ', TorrentsDB ' + answers[2].items.length + ', Comet ' + answers[3].items.length + ', shown ' + ranked.length);
  if (!ranked.length && down.length) return problem(areDown(down) + ', and the rest has nothing that plays.');
  if (!ranked.length && (found.length || answers.some(function (a) { return a.unusable || a.items.length; }))) {
    return problem('only cinema recordings, unusable files or links without seeders were found. Look in the Torrentio and Meteor lists.');
  }
  return ranked.map(toResult);
}

module.exports = { getStreams: getStreams };
