(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.NAFSpotifyCatalog = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PRIOR_DEFAULT = [0.02, 0.08, 0.10, 0.10, 0.18, 0.48, 0.04];
  const PRIOR_FRI_HEAVY = [0.01, 0.02, 0.03, 0.04, 0.10, 0.78, 0.02];
  const PRIOR_THU_FRI = [0.01, 0.03, 0.04, 0.06, 0.38, 0.46, 0.02];
  const PRIOR_TUE_FRI = [0.01, 0.04, 0.28, 0.08, 0.10, 0.47, 0.02];
  const PRIOR_MULTI_DAY = [0.01, 0.18, 0.16, 0.18, 0.16, 0.29, 0.02];
  const PRIOR_TUE_WED = [0.01, 0.08, 0.34, 0.34, 0.11, 0.10, 0.02];

  const CATEGORY_META = [
    { id: 'all', label: '全部风格' },
    { id: 'dnb', label: 'DnB / Jungle / Neuro' },
    { id: 'dubstep-bass', label: 'Dubstep / Bass / Riddim' },
    { id: 'melodic-bass', label: 'Melodic Bass / Future Bass' },
    { id: 'uk-bass', label: 'UK Bass / Garage / Grime' },
    { id: 'house-trance', label: 'House / Trance / Techno' },
    { id: 'asian-bass', label: 'Asian Bass / Doujin' },
    { id: 'indie-electronic', label: 'Indie Electronic / Wave' }
  ];

  function entry(name, category, opts = {}) {
    const aliases = Array.from(new Set([name, ...(opts.aliases || [])].map(s => String(s || '').trim()).filter(Boolean)));
    const extraLabelQueries = Array.from(new Set((opts.extraLabelQueries || []).map(s => String(s || '').trim()).filter(Boolean)));
    const artistQueries = Array.from(new Set((opts.artistQueries || []).map(s => String(s || '').trim()).filter(Boolean)));
    const releaseDayPrior = Array.isArray(opts.prior) && opts.prior.length === 7 ? opts.prior.slice() : PRIOR_DEFAULT.slice();
    const excludePatterns = Array.isArray(opts.excludePatterns) ? opts.excludePatterns.slice() : [];
    const strictSuffix = Boolean(opts.strictSuffix);
    return { name, category, aliases, extraLabelQueries, artistQueries, releaseDayPrior, excludePatterns, strictSuffix };
  }

  const RAW_CATALOG = [
    // ===== Melodic Bass / Future Bass =====
    entry('Ufality', 'melodic-bass'),
    entry('Stardust', 'melodic-bass'),
    entry('Sizeland', 'melodic-bass'),
    entry('ARWV', 'melodic-bass'),
    entry('Arctic Empire', 'melodic-bass'),
    entry('Paradise Music', 'melodic-bass'),
    entry('Future Bass Records', 'melodic-bass'),
    entry('Ophelia Records', 'melodic-bass', { prior: PRIOR_FRI_HEAVY, aliases: ['Ophelia Records', 'Ophelia'] }),
    entry('Heaven Sent', 'melodic-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('SQUAD Nation', 'melodic-bass'),
    entry('Nightblue Music', 'melodic-bass'),
    entry('Spiration Music', 'melodic-bass', { aliases: ['Spiration Music', 'Spiration'], extraLabelQueries: ['Spiration'] }),
    entry('Recursive Recordings', 'melodic-bass'),
    entry('Jupita', 'melodic-bass'),
    entry('Noiseporn', 'melodic-bass'),
    entry('Outertone', 'melodic-bass'),
    entry('Bass Boost', 'melodic-bass'),
    entry('Melodic Bassment Records', 'melodic-bass'),
    entry('Bass Rebels Records', 'melodic-bass', { aliases: ['Bass Rebels Records', 'Bass Rebels'] }),
    entry('Starling EDM', 'melodic-bass'),
    entry('MNTN Records', 'melodic-bass'),
    entry('FeelQ Recordings', 'melodic-bass'),
    entry('Legion Records', 'melodic-bass'),
    entry('Frostfyre Records', 'melodic-bass'),
    entry('Scan Records', 'melodic-bass'),
    entry('FreeMusicWave', 'melodic-bass'),
    entry('INVIBES Recordings', 'melodic-bass'),
    entry('Protocol Recordings', 'melodic-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Exuvium Records', 'melodic-bass'),
    entry('Jade City Records', 'melodic-bass'),
    entry('Atelier Records', 'melodic-bass'),
    entry('Flight Zone Records', 'melodic-bass'),
    entry('Euphonix Recordings', 'melodic-bass'),
    entry('Simplify Recordings', 'melodic-bass'),
    entry('Seeking Blue', 'melodic-bass', { aliases: ['Seeking Blue', 'Seeking Blue Records'], extraLabelQueries: ['Seeking Blue Records'] }),
    entry('Lost In Dreams Records', 'melodic-bass', { aliases: ['Lost In Dreams Records', 'Lost In Dreams'], prior: PRIOR_FRI_HEAVY }),
    entry('bitbird', 'melodic-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Lowly', 'melodic-bass', { aliases: ['Lowly', 'Lowly Palace'], prior: PRIOR_MULTI_DAY }),
    entry('Proximity', 'melodic-bass', { prior: PRIOR_MULTI_DAY }),
    entry('Rushdown', 'melodic-bass', { prior: PRIOR_THU_FRI }),
    entry('Welcome Records', 'melodic-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Lacuna', 'melodic-bass', { aliases: ['Lacuna', 'Lacuna Recordings', 'Lacuna Recs'], extraLabelQueries: ['Lacuna Recordings', 'Lacuna Recs'], prior: PRIOR_FRI_HEAVY }),

    // ===== Dubstep / Bass / Riddim =====
    entry('Disciple', 'dubstep-bass', { aliases: ['Disciple', 'Disciple Recordings', 'Disciple Round Table'], extraLabelQueries: ['Disciple Round Table'], prior: PRIOR_TUE_FRI }),
    entry('Killed It!', 'dubstep-bass', { aliases: ['Killed It!', 'Killed It'], extraLabelQueries: ['Killed It'], prior: PRIOR_FRI_HEAVY }),
    entry('TELEFUZZ', 'dubstep-bass', { aliases: ['TELEFUZZ', 'Telefuzz'], prior: PRIOR_FRI_HEAVY }),
    entry('Subsidia', 'dubstep-bass', { prior: PRIOR_TUE_WED }),
    entry('Deadbeats', 'dubstep-bass', { aliases: ['Deadbeats', 'Deadbeats Acquisition UMC'], prior: PRIOR_FRI_HEAVY }),
    entry('Bassrush', 'dubstep-bass', { aliases: ['Bassrush', 'Bassrush Records'], extraLabelQueries: ['Bassrush Records'], prior: PRIOR_THU_FRI }),
    entry('Kannibalen Records', 'dubstep-bass', { prior: PRIOR_TUE_FRI }),
    entry('Cyclops Recordings', 'dubstep-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Halcyon', 'dubstep-bass', { aliases: ['Halcyon', 'HALCYON'], prior: PRIOR_FRI_HEAVY }),
    entry('WAKAAN', 'dubstep-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Rude Service', 'dubstep-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Memory Palace', 'dubstep-bass', { aliases: ['Memory Palace', 'Memory Palace Records'], prior: PRIOR_FRI_HEAVY }),
    entry('Sable Valley Records', 'dubstep-bass', { aliases: ['Sable Valley Records', 'Sable Valley'], prior: PRIOR_FRI_HEAVY }),
    entry('NIGHTMODE', 'dubstep-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Quality Goods Records', 'dubstep-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Neoluminum', 'dubstep-bass'),
    entry('Reinelex Records', 'dubstep-bass'),
    entry('The Half Heart Project', 'dubstep-bass'),
    entry('Unbeyond Anthologies', 'dubstep-bass'),
    entry('Tonality', 'dubstep-bass'),
    entry('Oblivion Audio', 'dubstep-bass'),
    entry('Interval Audio', 'dubstep-bass'),
    entry('Full Flex Audio', 'dubstep-bass'),
    entry('Shuttle Recs', 'dubstep-bass'),
    entry('Frozen Fox Records', 'dubstep-bass'),
    entry('Mithril Records', 'dubstep-bass'),
    entry('Gravitas Recordings', 'dubstep-bass'),
    entry('Odyzey Music', 'dubstep-bass'),
    entry('HQThree Records', 'dubstep-bass'),
    entry('MorFlo Records', 'dubstep-bass'),
    entry('MONTA', 'dubstep-bass'),
    entry('BREAK ROOM', 'dubstep-bass'),
    entry('broke', 'dubstep-bass'),
    entry('DirtySnatcha Records', 'dubstep-bass'),
    entry('Basscapital Recs', 'dubstep-bass'),
    entry('A Records', 'dubstep-bass'),
    entry('High Caliber Records', 'dubstep-bass'),
    entry('Bad Medic Records', 'dubstep-bass'),
    entry('Sounds Of Mayhem', 'dubstep-bass'),
    entry('Bass Darkness', 'dubstep-bass'),
    entry('Antithesys Records', 'dubstep-bass'),
    entry('PRIMAL RECORDS', 'dubstep-bass'),
    entry('Seikatsu Records', 'dubstep-bass'),
    entry('Let Them Cook Records', 'dubstep-bass'),
    entry('Bite This!', 'dubstep-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Beat Intelligence Network', 'dubstep-bass'),
    entry('Gud Vibrations', 'dubstep-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Trippy Bee Records', 'dubstep-bass'),

    // ===== DnB / Jungle / Neuro =====
    entry('DnB Allstars Records', 'dnb', { aliases: ['DnB Allstars Records', 'DnB Allstars'], extraLabelQueries: ['DnB Allstars'], artistQueries: ['DnB Allstars'], prior: PRIOR_THU_FRI }),
    entry('Hospital Records', 'dnb', { aliases: ['Hospital Records', 'Take Me To The Hospital / DeVice'], prior: PRIOR_THU_FRI }),
    entry('Liquicity', 'dnb', { aliases: ['Liquicity', 'Liquicity Records'], extraLabelQueries: ['Liquicity Records'], prior: PRIOR_THU_FRI }),
    entry('UKF', 'dnb', { aliases: ['UKF', 'UKF Music'], prior: PRIOR_THU_FRI }),
    entry('Dark Machine Recs', 'dnb', { aliases: ['Dark Machine Recs', 'Dark Machine Records', 'Dark Machine'], extraLabelQueries: ['Dark Machine Records'], prior: PRIOR_FRI_HEAVY }),
    entry('Darkshire Sound', 'dnb', { aliases: ['Darkshire Sound', 'Darkshire'], prior: PRIOR_THU_FRI }),
    entry('V Recordings', 'dnb', { aliases: ['V Recordings', 'Liquid V', 'Chronic'], extraLabelQueries: ['Liquid V'], prior: PRIOR_FRI_HEAVY }),
    entry('Fokuz Recordings', 'dnb', { aliases: ['Fokuz Recordings', 'Fokuz'], prior: PRIOR_FRI_HEAVY }),
    entry('Sofa Sound', 'dnb', { aliases: ['Sofa Sound', 'Sofa Sound Bristol'], prior: PRIOR_THU_FRI }),
    entry('Elevate Records', 'dnb', { aliases: ['Elevate Records', 'Elevate Records (UK)'], excludePatterns: [/\belevate\s*[-–—]\s*records\b/i, /^elevate$/i], strictSuffix: true, prior: PRIOR_FRI_HEAVY }),
    entry('DeVice', 'dnb', { aliases: ['DeVice', 'DeVice Records', 'Take Me To The Hospital / DeVice'], prior: PRIOR_FRI_HEAVY }),
    entry('Wobbles & Waffles', 'dnb', { aliases: ['Wobbles & Waffles', 'Wobbles and Waffles'], prior: PRIOR_FRI_HEAVY }),
    entry('Galacy Records', 'dnb', { aliases: ['Galacy Records', 'Galacy'], prior: PRIOR_THU_FRI }),
    entry('Soulvent Records', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Shogun Audio', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Critical Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('RAM Records', 'dnb', { aliases: ['RAM Records', 'Ram Records', 'Program'], prior: PRIOR_FRI_HEAVY }),
    entry('Eatbrain', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Vision Recordings', 'dnb', { aliases: ['Vision Recordings', 'VISION'], prior: PRIOR_FRI_HEAVY }),
    entry('Neosignal', 'dnb', { aliases: ['Neosignal', 'Neosignal Recordings'], prior: PRIOR_FRI_HEAVY }),
    entry('Virus Recordings', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Metalheadz', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Spearhead Records', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Integral Records', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Dispatch Recordings', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('1985 Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Playaz Recordings', 'dnb', { aliases: ['Playaz Recordings', 'Real Playaz'], prior: PRIOR_FRI_HEAVY }),
    entry('Born On Road', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Low Down Deep', 'dnb', { aliases: ['Low Down Deep', 'Low Down Deep Recordings'], prior: PRIOR_FRI_HEAVY }),
    entry('Sleepless Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Hanzom Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Evolution Chamber', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Korsakov Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('SINE Audio', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Four Corners Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Citrus Recordings', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Celsius Recordings', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Pilot.', 'dnb', { aliases: ['Pilot.', 'Pilot'], prior: PRIOR_TUE_FRI }),
    entry('High Tea Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('DNBB Records', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Viper Recordings', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Paperfunk Recordings', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Delta9 Recordings', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Automata Music', 'dnb'),
    entry('Flexout Audio', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Symmetry Recordings', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('GLITCH.', 'dnb'),
    entry('RIOT RECORDS', 'dnb'),
    entry('Play Me Records', 'dnb'),
    entry('play:music', 'dnb'),
    entry('DnB Doctor.', 'dnb', { aliases: ['DnB Doctor.', 'DnB Doctor'] }),
    entry('Souped Up Records', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Neksus Sound', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Gunsta Records', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('MODUS', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Blackout Music NL', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Overview Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),

    // ===== UK Bass / Garage / Grime =====
    entry('YosH', 'uk-bass', { aliases: ['YosH', 'Yosh Bass', 'YosH Records'], extraLabelQueries: ['Yosh Bass'], prior: PRIOR_FRI_HEAVY }),
    entry('Crucast', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Night Bass', 'uk-bass', { aliases: ['Night Bass', 'Night Bass Records'], prior: PRIOR_FRI_HEAVY }),
    entry('3000 Bass', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Deeprot', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Chip Butty Records', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('ATW Records', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('EC2A', 'uk-bass', { aliases: ['EC2A', 'ec2a'], prior: PRIOR_FRI_HEAVY }),
    entry('Kiwi Rekords', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Time Is Now', 'uk-bass', { aliases: ['Time Is Now', 'Shall Not Fade / Time Is Now'], prior: PRIOR_FRI_HEAVY }),
    entry('Scuffed Recordings', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),

    // ===== House / Trance / Mainstream EDM =====
    entry('Monstercat', 'house-trance', { prior: PRIOR_MULTI_DAY }),
    entry('NCS', 'house-trance', { aliases: ['NCS', 'NoCopyrightSounds'], prior: PRIOR_MULTI_DAY }),
    entry('AVA Recordings', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Circus Records', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Thrive Music', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('This Never Happened', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Enhanced', 'house-trance', { aliases: ['Enhanced', 'Enhanced Music', 'Enhanced Recordings', 'Enhanced Progressive'], prior: PRIOR_FRI_HEAVY }),
    entry('Anjunadeep', 'house-trance', { prior: PRIOR_TUE_FRI }),
    entry('Anjunabeats', 'house-trance', { prior: PRIOR_TUE_FRI }),
    entry('mau5trap', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Armada', 'house-trance', { aliases: ['Armada Music', 'Armada', 'Armada Captivating', 'Armada Music Albums'], extraLabelQueries: ['Armada Music'], prior: PRIOR_FRI_HEAVY }),
    entry('Meanwhile Recordings', 'house-trance'),
    entry('Intensity Recordings', 'house-trance'),
    entry('Edm Mania Recordings', 'house-trance'),
    entry('Umpire Records', 'house-trance'),
    entry('Solvana Records', 'house-trance'),
    entry('frequency fifty six', 'house-trance'),
    entry('Dim Mak', 'house-trance', { aliases: ['Dim Mak', 'Dim Mak Records'], prior: PRIOR_FRI_HEAVY }),
    entry('The MasterBeat Project', 'house-trance'),
    entry('The MasterBeat Horizon', 'house-trance'),
    entry('Emotions Control Music', 'house-trance'),
    entry('IN / ROTATION', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Insomniac Records', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('FSOE', 'house-trance', { aliases: ['FSOE', 'Future Sound of Egypt'], prior: PRIOR_FRI_HEAVY }),
    entry('Confession', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Black hole Recordings', 'house-trance', { aliases: ['Black hole Recordings', 'Black Hole Recordings'], prior: PRIOR_FRI_HEAVY }),
    entry('Interstellar', 'house-trance', { aliases: ['Interstellar', 'Interstellar Recordings'], prior: PRIOR_FRI_HEAVY }),
    entry('Future Classic', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Hypersia Records', 'house-trance'),
    entry('STMPD RCRDS', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Revealed Recordings', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Hexagon', 'house-trance', { aliases: ['Hexagon', 'HEXAGON'], prior: PRIOR_FRI_HEAVY }),

    // ===== Asian Bass / Doujin / Electronic =====
    entry('UXN', 'asian-bass'),
    entry('Port Zero', 'asian-bass'),
    entry('More Bass More Good', 'asian-bass'),
    entry('Asahi Crew', 'asian-bass'),
    entry('Lunar Bass Records', 'asian-bass'),
    entry('MOTTO MUSIC', 'asian-bass'),
    entry('Ridmic', 'asian-bass'),
    entry('4 Jungle Records', 'asian-bass'),
    entry('Motive Hunter Audio', 'asian-bass'),
    entry('YANA Music', 'asian-bass'),
    entry('FRAKTVRED', 'asian-bass'),
    entry('Elephant Trunk', 'asian-bass'),
    entry('Salia Sounds', 'asian-bass'),
    entry('Kingdom Audio', 'asian-bass'),
    entry('MEGAREX', 'asian-bass'),
    entry('HARDCORE TANO*C', 'asian-bass'),
    entry('Diverse System', 'asian-bass'),
    entry('Trekkie Trax', 'asian-bass', { aliases: ['Trekkie Trax', 'TREKKIE TRAX'] }),

    // ===== Indie Electronic / Wave =====
    entry('Mugic.us Records', 'indie-electronic', { aliases: ['Mugic.us', 'Mugic.us Records'], extraLabelQueries: ['Mugic.us'], prior: PRIOR_MULTI_DAY }),
    entry('West Cove Recordings', 'indie-electronic'),
    entry('High Resistance', 'indie-electronic'),
    entry('Serenadé Music', 'indie-electronic'),
    entry('Sky Bass Records', 'indie-electronic'),
    entry('LVLD Music', 'indie-electronic'),
    entry('Jadu Dala', 'indie-electronic'),
    entry('DEEPNAS', 'indie-electronic'),
    entry('Eons Away Label', 'indie-electronic'),
    entry('HellCat Media', 'indie-electronic'),
    entry('Light New Fires', 'indie-electronic'),
    entry('Manifest', 'indie-electronic'),
    entry('Futurized Records', 'indie-electronic'),
    entry('IX Recorders', 'indie-electronic'),
    entry('The QR Network', 'indie-electronic'),
    entry('Drama Club Recordings', 'indie-electronic')
  ];

  // Deduplicate catalog by normalized name while merging aliases/queries
  const catalogMap = new Map();
  for (const item of RAW_CATALOG) {
    const key = item.name.toLowerCase();
    if (!catalogMap.has(key)) {
      catalogMap.set(key, item);
      continue;
    }
    const existing = catalogMap.get(key);
    existing.aliases = Array.from(new Set([...existing.aliases, ...item.aliases]));
    existing.extraLabelQueries = Array.from(new Set([...existing.extraLabelQueries, ...item.extraLabelQueries]));
    existing.artistQueries = Array.from(new Set([...existing.artistQueries, ...item.artistQueries]));
    existing.excludePatterns = Array.from(new Set([...(existing.excludePatterns || []), ...(item.excludePatterns || [])]));
    existing.strictSuffix = Boolean(existing.strictSuffix || item.strictSuffix);
  }
  const LABEL_CATALOG = Array.from(catalogMap.values());
  const SP_DEFAULT_LABELS = LABEL_CATALOG.map(it => it.name);

  const ALIAS_LOOKUP = new Map();
  for (const item of LABEL_CATALOG) {
    ALIAS_LOOKUP.set(item.name.toLowerCase(), item);
    for (const al of item.aliases) {
      ALIAS_LOOKUP.set(al.toLowerCase(), item);
    }
  }

  function findCatalogEntry(nameOrAlias) {
    const raw = String(nameOrAlias || '').trim();
    if (!raw) return null;
    const exact = ALIAS_LOOKUP.get(raw.toLowerCase());
    if (exact) return exact;
    return entry(raw, 'indie-electronic');
  }

  function normalizeLabelName(s) {
    return String(s || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
      .trim();
  }

  function stripLabelNoise(norm) {
    return String(norm || '')
      .replace(/^(?:(?:c|p)\s+)?(?:19|20)\d{2}\s+/g, '')
      .trim();
  }

  function stripLabelSuffixes(norm) {
    return stripLabelNoise(norm)
      .replace(/\b(records|recordings|recording|music|audio|recs|rec|sound|sounds|entertainment|group|label|edition|digital|publishing|inc|llc|ltd|limited|gmbh|bv|b v|sa|plc|uk|nl|us|de)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const GENERIC_SINGLE_WORD_CORES = new Set([
    'elevate', 'scan', 'legion', 'vision', 'critical', 'dispatch', 'integral',
    'symmetry', 'overview', 'manifest', 'device', 'pilot', 'glitch', 'stardust',
    'paradise', 'simplify', 'welcome', 'protocol', 'hexagon', 'confession',
    'interstellar', 'enhanced', 'memory', 'quality', 'interval', 'tonality',
    'oblivion', 'primal', 'shuttle', 'rude', 'broke', 'a', 'program', 'chronic', 'modus'
  ]);

  const ALLOWED_TRAILING_TOKENS = new Set([
    'uk', 'nl', 'us', 'de', 'records', 'recordings', 'recording', 'music', 'audio',
    'recs', 'rec', 'sound', 'sounds', 'ltd', 'limited', 'llc', 'inc', 'gmbh',
    'silk', 'instinct', 'uncaged', 'bristol', 'albums', 'captivating',
    'round', 'table', 'umc', 'digital', 'group', 'entertainment'
  ]);

  function matchesExcludePattern(pattern, rawText) {
    if (!pattern || !rawText) return false;
    if (pattern instanceof RegExp) return pattern.test(rawText);
    return rawText.toLowerCase().includes(String(pattern).toLowerCase());
  }

  function hasAllowedTrailingTokens(remainder) {
    const tokens = String(remainder || '').trim().split(/\s+/).filter(Boolean);
    return tokens.length > 0 && tokens.every(tok => ALLOWED_TRAILING_TOKENS.has(tok));
  }

  function matchesLabelEntry(catalogEntry, spotifyLabel, queryKind = 'label') {
    if (queryKind === 'artist') return true;
    const rawSp = String(spotifyLabel || '').trim();
    const sp = stripLabelNoise(normalizeLabelName(rawSp));
    if (!sp) return true;

    const rawSegments = Array.from(new Set([
      rawSp,
      ...rawSp.split(/[\/|,;()]+/)
    ].map(s => String(s || '').trim()).filter(Boolean)));

    const excludePatterns = Array.isArray(catalogEntry?.excludePatterns) ? catalogEntry.excludePatterns : [];
    for (const pat of excludePatterns) {
      if (matchesExcludePattern(pat, rawSp)) return false;
    }

    const rawCandidates = [catalogEntry?.name, ...(catalogEntry?.aliases || []), ...(catalogEntry?.extraLabelQueries || [])]
      .map(s => String(s || '').trim())
      .filter(Boolean);
    const catalogHasHyphen = rawCandidates.some(s => /[-–—]/.test(s));
    const hyphenGenericSuffixRe = /\b[a-z0-9]+\s*[-–—]\s*(?:records|recordings|music|audio|recs)\b/i;

    const spSegments = [];
    for (const rawSeg of rawSegments) {
      let excluded = false;
      for (const pat of excludePatterns) {
        if (matchesExcludePattern(pat, rawSeg)) {
          excluded = true;
          break;
        }
      }
      if (excluded) continue;
      if (!catalogHasHyphen && hyphenGenericSuffixRe.test(rawSeg)) continue;
      const normSeg = stripLabelNoise(normalizeLabelName(rawSeg));
      if (normSeg) spSegments.push(normSeg);
    }
    if (!spSegments.length) return false;

    const candidates = rawCandidates
      .map(s => stripLabelNoise(normalizeLabelName(s)))
      .filter(Boolean);

    for (const cand of candidates) {
      const candCore = stripLabelSuffixes(cand);
      const requireExactOrSuffix = Boolean(catalogEntry?.strictSuffix) || GENERIC_SINGLE_WORD_CORES.has(candCore);
      for (const seg of spSegments) {
        if (seg === cand) return true;
        const segCore = stripLabelSuffixes(seg);
        if (!requireExactOrSuffix && candCore.length >= 2 && segCore === candCore) return true;
        if (cand.length >= 4 && seg.startsWith(cand + ' ')) {
          const remainder = seg.slice(cand.length + 1);
          if (hasAllowedTrailingTokens(remainder)) return true;
        }
        if (!requireExactOrSuffix && candCore.length >= 4 && segCore && segCore.startsWith(candCore + ' ')) {
          const coreRemainder = segCore.slice(candCore.length + 1);
          if (hasAllowedTrailingTokens(coreRemainder)) return true;
        }
      }
    }
    return false;
  }

  function buildLabelQueries(catalogEntry, opts = {}) {
    const e = (typeof catalogEntry === 'string') ? findCatalogEntry(catalogEntry) : catalogEntry;
    const name = String(e?.name || '').trim();
    if (!name) return [];

    const isRawQuery = /\b(label|year|tag|upc|isrc|genre|artist|album|track):/i.test(name);
    const rangeDays = Math.max(1, Number(opts.rangeDays || 1));
    const yearQ = String(opts.yearQuery || '');
    const mode = String(opts.mode || 'smart'); // 'smart' | 'hot' | 'full'
    const heatTier = String(opts.heatTier || 'warm');

    if (isRawQuery) {
      return [{
        q: /year:|tag:/i.test(name) ? name : `${name}${yearQ}`,
        kind: 'raw',
        maxPages: Math.max(1, Number(opts.maxPages || 2)),
        skipDateFilter: /\b(year|tag:new):/i.test(name)
      }];
    }

    const queries = [];
    const seenQ = new Set();
    const pushQ = (q, kind, maxPages) => {
      if (!q || seenQ.has(q)) return;
      seenQ.add(q);
      queries.push({ q, kind, maxPages, skipDateFilter: false });
    };

    const runDeep = mode === 'full' || mode === 'hot' || heatTier === 'hot' || rangeDays > 3;

    if (rangeDays <= 14) {
      // tag:new searches the last 14 days without older popular albums burying day-0 releases
      pushQ(`label:"${name}" tag:new`, 'label', mode === 'full' ? 2 : 1);
      if (runDeep || (e.artistQueries && e.artistQueries.length) || (e.extraLabelQueries && e.extraLabelQueries.length)) {
        for (const extra of (e.extraLabelQueries || [])) {
          pushQ(`label:"${extra}" tag:new`, 'label', 1);
        }
        for (const aq of (e.artistQueries || [])) {
          pushQ(`artist:"${aq}" tag:new`, 'artist', 1);
        }
        if (runDeep && yearQ) {
          pushQ(`label:"${name}"${yearQ}`, 'label', mode === 'full' ? 3 : 1);
        }
      }
    } else {
      const pages = Math.max(2, Math.min(4, Number(opts.maxPages || 3)));
      pushQ(`label:"${name}"${yearQ}`, 'label', pages);
      for (const extra of (e.extraLabelQueries || [])) {
        pushQ(`label:"${extra}"${yearQ}`, 'label', 2);
      }
      for (const aq of (e.artistQueries || [])) {
        pushQ(`artist:"${aq}"${yearQ}`, 'artist', 2);
      }
    }

    return queries;
  }

  function emptyCounts() {
    return [0, 0, 0, 0, 0, 0, 0];
  }

  function normalizeWeekdayArray(arr) {
    const out = emptyCounts();
    if (!Array.isArray(arr)) return out;
    for (let i = 0; i < 7; i++) {
      const n = Number(arr[i] || 0);
      out[i] = Number.isFinite(n) && n > 0 ? n : 0;
    }
    return out;
  }

  function computeDayHeat(labelName, dow, heatmapData) {
    const entryObj = findCatalogEntry(labelName);
    const targetDow = ((Number(dow) || 0) % 7 + 7) % 7;
    const labelsMap = (heatmapData && (heatmapData.labels || heatmapData)) || {};
    const rec = labelsMap[entryObj?.name || labelName] || labelsMap[String(labelName || '').toLowerCase()] || null;
    const ncm = normalizeWeekdayArray(rec?.ncm);
    const spo = normalizeWeekdayArray(rec?.spo);
    const prior = normalizeWeekdayArray(entryObj?.releaseDayPrior || PRIOR_DEFAULT);

    const ncmSum = ncm.reduce((a, b) => a + b, 0);
    const spoSum = spo.reduce((a, b) => a + b, 0);
    const realSamples = ncmSum + spoSum;

    const priorWeight = realSamples >= 12 ? 2.0 : 4.5;
    const weighted = emptyCounts();
    let total = 0;
    for (let d = 0; d < 7; d++) {
      const val = (ncm[d] * 1.0) + (spo[d] * 2.0) + (prior[d] * priorWeight);
      weighted[d] = val;
      total += val;
    }

    const probs = weighted.map(v => (total > 0 ? v / total : 1 / 7));
    const prob = probs[targetDow] || 0;

    let tier = 'warm';
    if (realSamples >= 3) {
      if (prob >= 0.15) tier = 'hot';
      else if (prob < 0.05) tier = 'cold';
    } else {
      if ((prior[targetDow] || 0) >= 0.15) tier = 'hot';
    }

    return {
      label: entryObj?.name || labelName,
      dow: targetDow,
      prob,
      probs,
      tier,
      realSamples,
      ncm,
      spo
    };
  }

  function planLabelScanOrder(entries, targetDow, heatmapData, categoryFilter = 'all') {
    const tierScore = { hot: 3, warm: 2, cold: 1 };
    const filtered = (Array.isArray(entries) ? entries : LABEL_CATALOG)
      .map(it => (typeof it === 'string' ? findCatalogEntry(it) : it))
      .filter(Boolean)
      .filter(it => !categoryFilter || categoryFilter === 'all' || it.category === categoryFilter);

    return filtered.map((it, idx) => {
      const heat = computeDayHeat(it.name, targetDow, heatmapData);
      return {
        entry: it,
        heat,
        origIndex: idx
      };
    }).sort((a, b) => {
      const td = (tierScore[b.heat.tier] || 0) - (tierScore[a.heat.tier] || 0);
      if (td !== 0) return td;
      const pd = b.heat.prob - a.heat.prob;
      if (Math.abs(pd) > 0.005) return pd;
      return b.heat.realSamples - a.heat.realSamples || a.origIndex - b.origIndex;
    });
  }

  function beijingWeekday(dateStrOrTs) {
    let ts = 0;
    if (typeof dateStrOrTs === 'number') {
      ts = dateStrOrTs;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateStrOrTs || '').trim())) {
      ts = Date.parse(String(dateStrOrTs).trim() + 'T12:00:00Z');
    } else {
      ts = Date.parse(String(dateStrOrTs || ''));
    }
    if (!Number.isFinite(ts)) return -1;
    const bj = new Date(ts + 8 * 3600 * 1000);
    return bj.getUTCDay();
  }

  function recordObservedReleaseDates(heatmapStore, labelName, albums) {
    if (!heatmapStore || typeof heatmapStore !== 'object') return false;
    if (!heatmapStore.labels || typeof heatmapStore.labels !== 'object') heatmapStore.labels = {};
    if (!heatmapStore.seen || typeof heatmapStore.seen !== 'object') heatmapStore.seen = {};

    const entryObj = findCatalogEntry(labelName);
    const key = entryObj?.name || String(labelName || '').trim();
    if (!key) return false;

    if (!heatmapStore.labels[key]) {
      heatmapStore.labels[key] = { ncm: emptyCounts(), spo: emptyCounts(), updatedAt: 0 };
    }
    const rec = heatmapStore.labels[key];
    rec.spo = normalizeWeekdayArray(rec.spo);

    let changed = false;
    for (const alb of Array.isArray(albums) ? albums : []) {
      const rel = String(alb?.release_date || alb?.releaseDate || '').trim();
      const prec = String(alb?.release_date_precision || 'day');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rel) || prec !== 'day') continue;
      const albId = String(alb?.id || `${key}:${alb?.name || ''}:${rel}`);
      const seenKey = `${key}|${albId}`;
      if (heatmapStore.seen[seenKey]) continue;
      const dow = beijingWeekday(rel);
      if (dow < 0 || dow > 6) continue;
      rec.spo[dow] += 1;
      heatmapStore.seen[seenKey] = dow + 1;
      changed = true;
    }
    if (changed) {
      rec.updatedAt = Date.now();
      heatmapStore.updatedAt = Date.now();
    }
    return changed;
  }

  function mergeHeatmapSources(baseData, overlayData) {
    const out = { version: 1, updatedAt: Date.now(), labels: {} };
    const srcA = (baseData && (baseData.labels || baseData)) || {};
    const srcB = (overlayData && (overlayData.labels || overlayData)) || {};
    const keys = new Set([...Object.keys(srcA), ...Object.keys(srcB)]);
    for (const k of keys) {
      if (k === 'version' || k === 'updatedAt' || k === 'seen' || k === 'labels') continue;
      const a = srcA[k] || {};
      const b = srcB[k] || {};
      const ncmA = normalizeWeekdayArray(a.ncm);
      const ncmB = normalizeWeekdayArray(b.ncm);
      const spoA = normalizeWeekdayArray(a.spo);
      const spoB = normalizeWeekdayArray(b.spo);
      out.labels[k] = {
        ncm: ncmA.map((v, i) => Math.max(v, ncmB[i])),
        spo: spoA.map((v, i) => Math.max(v, spoB[i])),
        updatedAt: Math.max(Number(a.updatedAt || 0), Number(b.updatedAt || 0))
      };
    }
    return out;
  }

  function normalizeMusicText(text) {
    return String(text || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\(\[\{]\s*(?:feat\.?|ft\.?|with)\b[^\)\]\}]*[\)\]\}]/gi, ' ')
      .replace(/\s+(?:feat\.?|ft\.?)\s+[^-\(\[\|]+$/gi, ' ')
      .replace(/\s*[-–—]\s*(?:single|ep|album|deluxe edition|deluxe)\s*$/gi, ' ')
      .replace(/[\(\[]\s*(?:explicit|clean|deluxe|remastered(?:\s+\d{4})?)\s*[\)\]]/gi, ' ')
      .replace(/&/g, ' and ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function tokenJaccard(aStr, bStr) {
    const a = new Set(normalizeMusicText(aStr).split(' ').filter(Boolean));
    const b = new Set(normalizeMusicText(bStr).split(' ').filter(Boolean));
    if (!a.size || !b.size) return 0;
    let inter = 0;
    for (const tok of a) if (b.has(tok)) inter++;
    const union = a.size + b.size - inter;
    return union > 0 ? inter / union : 0;
  }

  function extractArtistNames(item) {
    const raw = item?.artists || item?.ar || [];
    if (Array.isArray(raw)) {
      return raw.map(a => (typeof a === 'string' ? a : (a?.name || ''))).map(s => String(s).trim()).filter(Boolean);
    }
    if (typeof item?.artistName === 'string' && item.artistName.trim()) {
      return item.artistName.split(/[,/&]/).map(s => s.trim()).filter(Boolean);
    }
    return [];
  }

  function scoreNcmAlbumMatch(spItem, ncmAlbum) {
    const spTitle = normalizeMusicText(spItem?.name || '');
    const ncmTitle = normalizeMusicText(ncmAlbum?.name || '');
    if (!spTitle || !ncmTitle) return 0;

    let titleScore = 0;
    if (spTitle === ncmTitle) {
      titleScore = 0.62;
    } else if (ncmTitle.includes(spTitle) || spTitle.includes(ncmTitle)) {
      const ratio = Math.min(spTitle.length, ncmTitle.length) / Math.max(spTitle.length, ncmTitle.length);
      titleScore = 0.42 + 0.16 * ratio;
    } else {
      titleScore = 0.52 * tokenJaccard(spTitle, ncmTitle);
    }

    const spArtists = Array.from(new Set(extractArtistNames(spItem).map(normalizeMusicText).filter(Boolean)));
    const ncmArtists = Array.from(new Set([
      ...extractArtistNames(ncmAlbum),
      ncmAlbum?.artist?.name ? normalizeMusicText(ncmAlbum.artist.name) : ''
    ].map(normalizeMusicText).filter(Boolean)));

    const isVaArtist = name => name === 'various artists' || name === '群星' || name === 'various';
    const spIsVA = spArtists.some(isVaArtist);
    const ncmIsVA = ncmArtists.some(isVaArtist);
    const spLabelRaw = String(spItem?.label || spItem?.matchedLabel || '').trim();
    const spLabelEntry = spLabelRaw ? findCatalogEntry(spLabelRaw) : null;

    let matchedArtists = 0;
    if (spArtists.length && ncmArtists.length) {
      for (const sa of spArtists) {
        if (isVaArtist(sa) && ncmIsVA) {
          matchedArtists++;
          continue;
        }
        if (ncmArtists.some(na => {
          if (na === sa) return true;
          if (Math.min(na.length, sa.length) >= 3 && (na.includes(sa) || sa.includes(na))) return true;
          return tokenJaccard(sa, na) >= 0.7;
        })) {
          matchedArtists++;
        }
      }
    }

    const vaMatchesLabelArtist = Boolean(
      spIsVA && spLabelEntry && ncmArtists.some(na => matchesLabelEntry(spLabelEntry, na, 'label'))
    );
    const artistMatched = matchedArtists > 0 || vaMatchesLabelArtist;
    if (spArtists.length > 0 && ncmArtists.length > 0 && !artistMatched && !ncmIsVA) {
      return 0;
    }

    let artistScore = 0;
    if (matchedArtists > 0) {
      artistScore = 0.18 + 0.08 * Math.min(1, matchedArtists / spArtists.length);
    } else if (vaMatchesLabelArtist) {
      artistScore = 0.22;
    } else if (ncmIsVA) {
      artistScore = 0.08;
    } else if (spIsVA && ncmIsVA) {
      artistScore = 0.18;
    }

    let dateScore = 0;
    let diffDays = Infinity;
    const spDateStr = String(spItem?.release_date || spItem?.releaseDate || '').trim();
    const spTs = /^\d{4}-\d{2}-\d{2}$/.test(spDateStr) ? Date.parse(spDateStr + 'T00:00:00Z') : Number(spItem?.publishTime || 0);
    const ncmTs = Number(ncmAlbum?.publishTime || 0);
    const hasBothDates = spTs > 0 && ncmTs > 0;
    if (hasBothDates) {
      diffDays = Math.abs(spTs - ncmTs) / 86400000;
      if (diffDays <= 2.5) dateScore = 0.12;
      else if (diffDays <= 7.5) dateScore = 0.06;
      else if (diffDays <= 21) dateScore = 0.02;
      else if (diffDays > 60) dateScore = -0.22;
    }

    let labelScore = 0;
    const spLabel = normalizeLabelName(spItem?.label || spItem?.matchedLabel || '');
    const ncmCompany = normalizeLabelName(ncmAlbum?.company || '');
    if (spLabel && ncmCompany && (ncmCompany.includes(spLabel) || spLabel.includes(ncmCompany))) {
      labelScore = 0.05;
    }

    let total = titleScore + artistScore + dateScore + labelScore;
    if (spArtists.length > 0) {
      if (ncmArtists.length === 0) {
        total = Math.min(0.45, total);
      } else if (!artistMatched && ncmIsVA) {
        const spTokenCount = spTitle.split(' ').filter(Boolean).length;
        const strongVaTitle = (spTitle === ncmTitle)
          || (spTokenCount >= 2 && spTitle.length >= 8 && (ncmTitle.includes(spTitle) || spTitle.includes(ncmTitle)));
        const validVaDate = hasBothDates && diffDays <= 3.5;
        if (!(strongVaTitle && validVaDate && labelScore > 0)) {
          total = Math.min(0.45, total);
        }
      }
    }

    return Math.max(0, Math.min(1, Number(total.toFixed(4))));
  }

  return {
    CATEGORY_META,
    LABEL_CATALOG,
    SP_DEFAULT_LABELS,
    findCatalogEntry,
    normalizeLabelName,
    matchesLabelEntry,
    buildLabelQueries,
    computeDayHeat,
    planLabelScanOrder,
    recordObservedReleaseDates,
    mergeHeatmapSources,
    beijingWeekday,
    normalizeMusicText,
    scoreNcmAlbumMatch
  };
});
