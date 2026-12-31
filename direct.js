// Best Streams, direct links: runs one provider of another plugin collection, checks its links and gives them
// their place in the list of best-streams.js. Nuvio shows all parts of this repository in one tab.
//
// Each entry of the manifests has an id like "eclipsia.esvyl+eclipsia.evyrith", runs on its own, with its own 60 seconds, and its
// links come when its slowest provider is done, so providers of similar speed share one. Nuvio runs 10 entries at a time and
// makes a new film wait for the leftovers of the last one, so both tabs together have 10, and one of them always ends at once:
// "indian~..." works only for films and series in an Indian language, "dual~..." (the tab "Dual Audio", dual/manifest.json) only for the others.
// The laptop app runs all plugins on one single thread, where 43 providers held up the torrents for 4 to 7 s (measured 2026-12-31). It
// gets a few light ones only ("supportedPlatforms"), and those wait 2.5 s for the torrents of Best Streams ("later~" in the id).
// The provider's code is fetched from its own collection each time and is not copied here.

// jsDelivr serves files from GitHub; GitHub's own address stalled for a minute when several were fetched at once.
var COLLECTIONS = {
  eclipsia: 'https://cdn.eclipsia.dpdns.org/providers/',
  scraply: 'https://cdn.jsdelivr.net/gh/kotlinsyd/PlugX@main/providers/',
  michat88: 'https://cdn.jsdelivr.net/gh/michat88/nuvio-providers@main/providers/',
  izlelan: 'https://izlelan.com/manifest.json', // its folder changes with every version, so the manifest is asked
};
var TMDB = 'https://api.themoviedb.org/3';
var MAX_LINKS = 4; // per provider

// These gave the right films in our test and mostly hide the file's name. An unnamed file of any other provider is "not checked".
// Not mavonyx (MovieBox): it searches by title and gave a film of 96 minutes for one of 12, without a readable name.
var PROVEN = ['111477', 'kryxalia', 'esvyl', 'evyrith', 'rynara', 'sylphera', '67movies', 'dahmermovies', 'ace', 'loki', 'hancock'];

// --- The place in the list: the same key as in best-streams.js -------------------------------------
// The app sorts by name, so each name starts with invisible characters: 3 bits each for the group, the quality,
// the language and the kind (0 direct, 1 torrent), then 6 bits for the place among equals.
var QUALITY_ORDER = ['1080p', '720p', '4K', '1440p', 'SD', 'Unknown quality'];
var CHECKED = 0, UNSURE = 2, OTHER_LANGUAGE = 3;

function sortKey(group, quality, dubbed, kind, place) {
  function bits(value, count) { return ('000000' + value.toString(2)).slice(-count); }
  return (bits(group, 3) + bits(quality, 3) + bits(dubbed, 3) + bits(kind, 3) + bits(Math.min(place, 63), 6))
    .replace(/0/g, '\u200b').replace(/1/g, '\ufeff');
}

// --- Reading what a provider says -------------------------------------------------------------------
function clean(text) {
  return String(text || '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, ' ')
    .replace(/\[(?=object)/g, '(').replace(/\s+/g, ' ').trim();
}

function qualityOf(text) {
  if (/2160p?|\b4k\b|\buhd\b/i.test(text)) return '4K';
  if (/1440p?/i.test(text)) return '1440p';
  if (/1080[pi]?|\bfhd\b/i.test(text)) return '1080p';
  if (/720p?/i.test(text)) return '720p';
  if (/\b(576|540|480|360|240)p?\b|\bsd\b/i.test(text)) return 'SD';
  return null;
}

function qualityOfSize(width, height) { // wide films have few lines, so the width counts too
  if (width > 2600 || height > 1450) return '4K';
  if (width > 1950 || height > 1100) return '1440p';
  if (width > 1300 || height > 730) return '1080p';
  return width > 1000 || height > 570 ? '720p' : 'SD';
}

var LANGUAGES = [ // code, words, flags
  ['en', /\b(english|eng)\b/i, 'GB US'], ['hi', /\b(hindi|hin)\b/i, 'IN'], ['bn', /\b(bangla|bengali)\b/i, 'BD'],
  ['ta', /\btamil\b/i, ''], ['te', /\btelugu\b/i, ''], ['ml', /\bmalayalam\b/i, ''], ['kn', /\bkannada\b/i, ''],
  ['ja', /\b(japanese|jpn)\b/i, 'JP'], ['ko', /\b(korean|kor)\b/i, 'KR'], ['zh', /\b(chinese|mandarin|cantonese)\b/i, 'CN TW HK'],
  ['tr', /t[üu]rk[çc]e|\bturkish\b|\bdublaj\b/i, 'TR'], ['ar', /\barabic\b/i, 'SA EG'], ['de', /\b(german|deutsch)\b/i, 'DE'],
  ['fr', /\b(french|truefrench|vff?)\b/i, 'FR'], ['es', /\b(spanish|latino|castellano)\b/i, 'ES MX'], ['it', /\b(italian|ita)\b/i, 'IT'],
  ['pt', /\b(portuguese|dublado)\b/i, 'PT BR'], ['ru', /\brussian\b/i, 'RU'], ['uk', /\b(ukrainian|ukr)\b/i, 'UA'],
  ['id', /\bindonesian?\b/i, 'ID'], ['pl', /\bpolish\b/i, 'PL'], ['th', /\bthai\b/i, 'TH'], ['ur', /\burdu\b/i, 'PK'],
];

var INDIAN = ['hi', 'bn', 'ta', 'te', 'ml', 'kn', 'pa', 'mr', 'gu'];

function flag(country) {
  return String.fromCodePoint(country.charCodeAt(0) + 0x1f1a5, country.charCodeAt(1) + 0x1f1a5);
}

// The languages of the sound. [] when nothing is said, which nearly always means the original.
function languagesOf(text) {
  var marked = text.match(/(?:🎧|🌐)[^|\n]*/g); // some name the sound separately; then the film's title cannot mislead
  var sound = (marked ? marked.join(' ') : text.replace(/🎬[^|\n]*/g, ' ')).replace(/(altyaz[ıi]|subtitles?|subs?)\s*:[^|\n]*/gi, ' '); // "Ses: ... Altyazı: ..." names the subtitles last
  if (/\borijinal\b|\boriginal\b|\b(dual|multi)\b/i.test(sound)) return ['original'];
  return LANGUAGES.filter(function (l) {
    return l[1].test(sound) || (l[2] && l[2].split(' ').some(function (c) { return sound.indexOf(flag(c)) >= 0; }));
  }).map(function (l) { return l[0]; });
}

// Text without the film's own title ("The French Dispatch" is not French) and without "English subs".
function withoutTitle(text, film) {
  var words = squeezed(text).replace(/ (english|eng|hindi|hin) (soft|hard|hc)? ?sub(title)?(s|bed)?(?= )/g, ' ');
  (film ? film.titles : []).forEach(function (title) { words = words.split(squeezed(title)).join(' '); });
  return words;
}

// For the tab "Dual Audio": '' or for example "Hindi + English": Hindi and at least one other language. A playlist's own list of sounds
// is the best proof, then the names.
var NAMES = { en: 'English', bn: 'Bangla', ta: 'Tamil', te: 'Telugu', ml: 'Malayalam', kn: 'Kannada', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', tr: 'Turkish',
  de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese', ru: 'Russian', th: 'Thai', ur: 'Urdu' };
function dualText(item, film) {
  var original = film ? film.language : '';
  var heard = item.check.languages || [];
  var words = heard.length ? '' : withoutTitle([item.link.name, item.link.title, item.link.quality, item.link.language, fileName(item)].filter(Boolean).join(' '), film);
  function says(language) { return heard.indexOf(language) >= 0 || LANGUAGES.some(function (l) { return l[0] === language && l[1].test(words); }); }
  if (!says('hi')) return '';
  var others = Object.keys(NAMES).filter(says);
  if (!others.length && / (dual|multi) /.test(words)) others = [NAMES[original] ? original : 'en']; // "Dual Audio Hindi"
  if (!others.length) return '';
  var known = ['en', original].filter(function (language, n, all) { return others.indexOf(language) >= 0 && all.indexOf(language) === n; });
  return 'Hindi + ' + (known.length ? known : others.slice(0, 1)).map(function (language) { return NAMES[language]; }).join(' + ');
}

// 0 original or English or not said, 1 Hindi, 2 Bangla, 3 another language: the user's order.
function dubRank(languages, original) {
  if (!languages.length) return 0;
  function has(code) { return languages.indexOf(code) >= 0; }
  if (has('original') || has('en') || (original && has(original))) return 0;
  return has('hi') ? 1 : has('bn') ? 2 : 3;
}

// --- Is it the right film? --------------------------------------------------------------------------
// Some providers search a site by title and take the first hit when the film is not there: MoviesDrive gave the series
// "Big Mouth" for "Big Buck Bunny". The file's real name, from its address or the server's answer, shows it.
function decoded(text) { try { return decodeURIComponent(text); } catch (error) { return text; } }

function squeezed(text) { // "Schindler's List" and "Schindlers.List" are the same
  return ' ' + String(text || '').normalize('NFD').replace(/[\u0300-\u036f'’`]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
}

function holdsTitle(name, titles) {
  var words = squeezed(name);
  return titles.some(function (title) {
    var wanted = squeezed(title);
    return wanted.trim() && (words.indexOf(wanted) >= 0 || (wanted.length > 9 && words.replace(/ /g, '').indexOf(wanted.replace(/ /g, '')) >= 0));
  });
}

// true: right, false: wrong, null: the name does not tell.
function isRight(name, film, season, episode) {
  if (/\.(zip|rar|7z|tar|iso)$/i.test(name)) return false; // cannot be played
  var marker = /\bS(\d{1,2})[ ._-]*E(\d{1,3})(?:-?E?(\d{1,3})\b)?/i.exec(name) || /\b(\d{1,2})x(\d{2,3})\b/i.exec(name);
  if (marker && !season) return false;
  if (marker && (+marker[1] !== +season || +episode < +marker[2] || +episode > +(marker[3] || marker[2]))) return false;
  if (!film) return null;
  var titled = holdsTitle(name, film.titles);
  if (season) {
    var before = marker ? squeezed(name.slice(0, marker.index)).trim() : '';
    return titled && marker ? true : before && !titled && film.titles.length ? false : null;
  }
  var years = squeezed(name).match(/ (?:19|20)\d\d(?= )/g) || []; // a word of its own: not "1920x1080", not part of a code
  years = years.map(function (year) { return year.trim(); });
  years = years.filter(function (year) { return !film.titles.some(function (title) { return String(title).indexOf(year) >= 0; }); });
  if (years.length && film.year && !years.some(function (year) { return Math.abs(year - film.year) <= 1; })) return false;
  if (titled) return true;
  return film.titles.length && (years.length || /\b(2160|1080|720|480)p\b|blu-?ray|web-?(dl|rip)|hdrip|dvdrip/i.test(name)) ? false : null;
}

function fileName(item) {
  if (item.check.file) return item.check.file;
  var last = decoded(item.link.url.split(/[?#]/)[0].split('/').pop());
  return /\.(mkv|mp4|m4v|avi|mov|webm|ogv|ts|zip|rar|7z|tar|iso)$/i.test(last) ? last : '';
}

// --- Is the link alive? ----------------------------------------------------------------------------
// Gives null for a dead link. A playlist also tells its real quality and the languages of its sound.
async function check(link) {
  var headers = {};
  Object.keys(link.headers || {}).forEach(function (name) { if (!/^range$/i.test(name)) headers[name] = link.headers[name]; });
  var isList = /m3u8|hls/i.test(String(link.type || '')) || /\.m3u8/i.test(link.url);
  if (!isList) headers.Range = 'bytes=0-1023'; // enough to see that a film comes, not a web page
  var answer = await fetch(link.url, { headers: headers });
  if ([401, 403, 405, 429].indexOf(answer.status) >= 0) return { sure: false }; // may still accept the player
  if (!answer.ok) return null;
  var body = await answer.text();
  function header(name) { return String(answer.headers.get(name) || ''); }
  if (/^\s*#EXTM3U/.test(body)) {
    var best = 0, quality = null, sizes = /RESOLUTION=(\d+)x(\d+)/g, size;
    while ((size = sizes.exec(body))) if (+size[1] > best) { best = +size[1]; quality = qualityOfSize(+size[1], +size[2]); }
    var sounds = (body.match(/#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*/g) || []).join(' ');
    return { sure: true, quality: quality, languages: (sounds.match(/LANGUAGE="?[a-z]{2}/gi) || []).map(function (l) { return l.slice(-2).toLowerCase(); }) };
  }
  if (isList || /text\/html|json/i.test(header('content-type')) || /^\s*</.test(body)) return null;
  var named = /filename\*=[^']*'[^']*'([^;]+)/i.exec(header('content-disposition')) || /filename="?([^";]+)/i.exec(header('content-disposition'));
  return { sure: true, file: named ? decoded(named[1]) : '', bytes: +(/\/(\d+)\s*$/.exec(header('content-range')) || [])[1] || 0 };
}

// --- Running the provider ---------------------------------------------------------------------------
async function getText(url) {
  var answer = await fetch(url, {});
  if (!answer.ok) throw new Error('HTTP ' + answer.status);
  return answer.text();
}

async function codeUrl(collection, provider) {
  var base = COLLECTIONS[collection];
  if (!/\.json$/.test(base)) return base + provider + '.js';
  var entry = JSON.parse(await getText(base)).scrapers.filter(function (s) { return s.id === provider; })[0];
  if (!entry) throw new Error('no longer in its collection');
  return /^https:/.test(entry.filename) ? entry.filename : base.replace('manifest.json', entry.filename);
}

function start(code) { // in the same way as the app does it
  var module = { exports: {} };
  new Function('module', 'exports', code)(module, module.exports);
  return module.exports.getStreams || globalThis.getStreams;
}

// Only asked when there are links to compare. null when it is not known.
async function askFilm(id, type) {
  try {
    var key = typeof TMDB_API_KEY === 'string' ? TMDB_API_KEY.trim() : '';
    if (!key || !/^\d+$/.test(id)) return null;
    var film = JSON.parse(await getText(TMDB + (type === 'movie' ? '/movie/' : '/tv/') + id + '?append_to_response=alternative_titles&api_key=' + encodeURIComponent(key)));
    var others = film.alternative_titles || {};
    return {
      titles: [film.title, film.name, film.original_title, film.original_name].concat((others.titles || others.results || []).map(function (t) { return t.title; }))
        .filter(function (title) { return squeezed(title).trim(); }),
      year: +String(film.release_date || '').slice(0, 4) || 0,
      minutes: type === 'movie' ? film.runtime || 0 : 0,
      language: film.original_language || '',
    };
  } catch (error) {
    return null;
  }
}

async function linksOf(name, asked, dual, id, mediaType, season, episode) {
  var parts = name.split('.');
  var found;
  try {
    found = await start(await getText(await codeUrl(parts[0], parts[1])))(id, mediaType, season, episode);
  } catch (error) {
    console.warn('Best Streams: ' + name + ' failed: ' + (error && error.message));
    return [];
  }
  var seen = {};
  var links = (Array.isArray(found) ? found : []).filter(function (link) {
    if (link && link.url && typeof link.url === 'object') link.url = link.url.url;
    if (!link || typeof link.url !== 'string' || !/^https?:\/\//i.test(link.url) || link.infoHash || seen[link.url]) return false;
    return (seen[link.url] = true);
  }).map(function (link) {
    var words = [link.name, link.title, link.quality, link.language].filter(Boolean).join('\n');
    return { link: link, quality: qualityOf(clean(link.quality)) || qualityOf(clean(words)), languages: languagesOf(words) };
  });
  function byQuality(a, b) { return QUALITY_ORDER.indexOf(a.quality || 'Unknown quality') - QUALITY_ORDER.indexOf(b.quality || 'Unknown quality'); }
  links = links.sort(byQuality).slice(0, MAX_LINKS * (dual ? 4 : 2));
  await Promise.all(links.map(async function (item) { item.check = await check(item.link).catch(function () { return null; }); }));
  links = links.filter(function (item) { return item.check; });
  var alive = links.length;
  var film = alive ? await asked() : null;
  links = links.filter(function (item) {
    var file = fileName(item);
    var right = file ? isRight(file, film, mediaType === 'movie' ? 0 : season, episode) : null;
    if (right === null && PROVEN.indexOf(parts[1]) < 0) item.check.sure = false;
    var tooSmall = item.check.bytes && film && item.check.bytes < film.minutes * 60 * 12500; // 100 kbit/s: a trailer or a piece
    return right !== false && !tooSmall;
  });
  links.forEach(function (item) {
    item.quality = item.check.quality || item.quality || 'Unknown quality';
    if (item.check.languages && item.check.languages.length) item.languages = item.check.languages;
    else if (!item.languages.length) item.languages = languagesOf(withoutTitle(fileName(item), film));
    if (dual) item.dual = dualText(item, film);
  });
  if (dual) links = links.filter(function (item) { return item.dual; });
  var original = film ? film.language : '';
  console.log('Best Streams: ' + name + ' gave ' + (found || []).length + ', alive ' + alive + ', right ' + links.length);
  return links.sort(byQuality).slice(0, MAX_LINKS).map(function (item, place) {
    var link = item.link;
    // In the tab "Dual Audio": streams whose playlist lists both sounds come before files that only have the right name; those hosts refuse often.
    var known = item.dual && (item.dual.indexOf('English') >= 0 || item.dual.indexOf(NAMES[original] || '-') >= 0);
    var dubbed = dual ? (known ? 0 : 2) + ((item.check.languages || []).length ? 0 : 1) : dubRank(item.languages, original);
    var group = dubbed === 3 && !dual ? OTHER_LANGUAGE : item.check.sure ? CHECKED : UNSURE;
    var size = /^[\d.,]+\s*[KMGT]i?B$/i.test(clean(link.size)) ? clean(link.size) : '';
    return Object.assign({}, link, {
      name: sortKey(group, group === UNSURE ? 6 : QUALITY_ORDER.indexOf(item.quality), dubbed, 0, place) +
        [item.check.sure ? 'Direct' : 'Direct, not checked', item.quality, dual ? item.dual : dubbed ? ['Hindi', 'Bangla', 'other language'][dubbed - 1] : '', size]
          .filter(Boolean).join(' · '),
      title: undefined,
      quality: Array.from(parts[1] + ': ' + (clean(link.title) || clean(link.name))).slice(0, 100).join(''),
      size: undefined,
      language: undefined,
    });
  });
}

// "later~" in the id, only on the laptop: the torrents of Best Streams go first, see best-streams.js.
function waitForFirst() {
  var wait = /(^|:)later~/.test(String(SCRAPER_ID)) && typeof setTimeout === 'function';
  return wait ? new Promise(function (done) { setTimeout(done, 2500); }) : null;
}

async function getStreams(id, mediaType, season, episode) {
  var entry = /^(?:later~)?(?:(dual|indian)~)?(.*)$/.exec(String(SCRAPER_ID).split(':').pop()); // "<address of the manifest>:eclipsia.esvyl"
  var names = entry[2].split('+');
  var film = null;
  await waitForFirst();
  function asked() { return film || (film = askFilm(id, mediaType)); } // once for all providers
  if (entry[1]) {
    var known = await asked();
    if ((known !== null && INDIAN.indexOf(known.language) >= 0) !== (entry[1] === 'indian')) return [];
  }
  var lists = await Promise.all(names.map(function (name) {
    return linksOf(name, asked, entry[1] === 'dual', id, mediaType, season, episode).catch(function (error) {
      console.warn('Best Streams: ' + name + ' failed: ' + (error && error.message));
      return [];
    });
  }));
  return [].concat.apply([], lists);
}

module.exports = { getStreams: getStreams };
