// Best Streams, direct links: runs one provider of another plugin collection, checks its links and gives them
// their place in the list of best-streams.js. Nuvio shows all parts of this repository in one tab.
//
// The manifest lists this file many times, with ids like "eclipsia.esvyl" or "eclipsia.hexion+eclipsia.karnis". Each entry
// runs on its own, with its own 60 seconds, so one that hangs only loses its own links. Nuvio runs 10 at a time and makes
// a new film wait for the leftovers of the last one, so there must be few entries, and only quick ones: providers that
// delivered in our test stand alone, the others share an entry. The provider's code is fetched from its own
// collection each time and is not copied here.

// jsDelivr serves files from GitHub; GitHub's own address stalled for a minute when several were fetched at once.
var COLLECTIONS = {
  eclipsia: 'https://cdn.eclipsia.dpdns.org/providers/',
  scraply: 'https://cdn.jsdelivr.net/gh/kotlinsyd/PlugX@main/providers/',
  michat88: 'https://cdn.jsdelivr.net/gh/michat88/nuvio-providers@main/providers/',
  izlelan: 'https://izlelan.com/manifest.json', // its folder changes with every version, so the manifest is asked
};
var TMDB = 'https://api.themoviedb.org/3';
var MAX_LINKS = 4; // per provider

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

// 0 original or English or not said, 1 Hindi, 2 Bangla, 3 another language: the user's order.
function dubRank(languages, original) {
  if (!languages.length) return 0;
  function has(code) { return languages.indexOf(code) >= 0; }
  if (has('original') || has('en') || (original && has(original))) return 0;
  return has('hi') ? 1 : has('bn') ? 2 : 3;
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
  if (/^\s*#EXTM3U/.test(body)) {
    var best = 0, quality = null, sizes = /RESOLUTION=(\d+)x(\d+)/g, size;
    while ((size = sizes.exec(body))) if (+size[1] > best) { best = +size[1]; quality = qualityOfSize(+size[1], +size[2]); }
    var sounds = (body.match(/#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*/g) || []).join(' ');
    return { sure: true, quality: quality, languages: (sounds.match(/LANGUAGE="?[a-z]{2}/gi) || []).map(function (l) { return l.slice(-2).toLowerCase(); }) };
  }
  if (isList || /text\/html|json/i.test(answer.headers.get('content-type') || '') || /^\s*</.test(body)) return null;
  return { sure: true };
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

// Only asked when a link names a language that could be the film's own.
async function originalLanguage(id, type) {
  try {
    var key = typeof TMDB_API_KEY === 'string' ? TMDB_API_KEY.trim() : '';
    if (!key || !/^\d+$/.test(id)) return '';
    return JSON.parse(await getText(TMDB + (type === 'movie' ? '/movie/' : '/tv/') + id + '?api_key=' + encodeURIComponent(key))).original_language || '';
  } catch (error) {
    return '';
  }
}

async function linksOf(name, id, mediaType, season, episode) {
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
  links = links.sort(byQuality).slice(0, MAX_LINKS * 2);
  await Promise.all(links.map(async function (item) { item.check = await check(item.link).catch(function () { return null; }); }));
  links = links.filter(function (item) { return item.check; });
  links.forEach(function (item) {
    item.quality = item.check.quality || item.quality || 'Unknown quality';
    if (item.check.languages && item.check.languages.length) item.languages = item.check.languages;
  });
  var original = links.some(function (item) { return dubRank(item.languages, '') > 0; }) ? await originalLanguage(id, mediaType) : '';
  console.log('Best Streams: ' + name + ' gave ' + (found || []).length + ', alive ' + links.length);
  return links.sort(byQuality).slice(0, MAX_LINKS).map(function (item, place) {
    var link = item.link;
    var dubbed = dubRank(item.languages, original);
    var group = dubbed === 3 ? OTHER_LANGUAGE : item.check.sure ? CHECKED : UNSURE;
    var size = /^[\d.,]+\s*[KMGT]i?B$/i.test(clean(link.size)) ? clean(link.size) : '';
    return Object.assign({}, link, {
      name: sortKey(group, group === UNSURE ? 6 : QUALITY_ORDER.indexOf(item.quality), dubbed, 0, place) +
        [item.check.sure ? 'Direct' : 'Direct, not checked', item.quality, dubbed ? ['Hindi', 'Bangla', 'other language'][dubbed - 1] : '', size]
          .filter(Boolean).join(' · '),
      title: undefined,
      quality: Array.from(parts[1] + ': ' + (clean(link.title) || clean(link.name))).slice(0, 100).join(''),
      size: undefined,
      language: undefined,
    });
  });
}

async function getStreams(id, mediaType, season, episode) {
  var names = String(SCRAPER_ID).split(':').pop().split('+'); // "<address of the manifest>:eclipsia.esvyl"
  var lists = await Promise.all(names.map(function (name) {
    return linksOf(name, id, mediaType, season, episode).catch(function (error) {
      console.warn('Best Streams: ' + name + ' failed: ' + (error && error.message));
      return [];
    });
  }));
  return [].concat.apply([], lists);
}

module.exports = { getStreams: getStreams };
