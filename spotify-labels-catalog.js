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

  // Legal/region suffixes that may legally trail a label name on Spotify
  // (strictly separated from distinct label-suffix words like Music/Records/Recordings/Audio).
  const LEGAL_REGION_TRAILING_RE = /(?:\s+(?:uk|nl|us|usa|de|eu|au|ca|jp|fr|be|se|nz|pl|cz|br|ru|cn|kr|it|es|ch|at|pt|ltd|limited|llc|inc|gmbh|sa|bv|b\s+v|plc|pty|ab|ag|sarl|corp|co|lp|llp|srl))+$/i;

  const RECORDING_SUFFIX_TRAILING_RE = /\s+(?:records|recordings|recording|recs|rec)$/i;

  const LABEL_SUFFIX_STRIP_RE = /\b(records|recordings|recording|music|audio|recs|rec|sound|sounds|entertainment|group|label|edition|digital|publishing|rekords|rcrds|inc|llc|ltd|limited|gmbh|bv|b\s+v|sa|plc|pty|uk|nl|us|usa|de|eu|au|ca|jp|fr|be|se|nz|pl|cz|br|ru|cn|kr|it|es|ch|at|pt)\b/g;

  const GENERIC_SINGLE_WORD_CORES = new Set([
    'elevate', 'scan', 'legion', 'vision', 'critical', 'dispatch', 'integral',
    'symmetry', 'overview', 'manifest', 'device', 'pilot', 'glitch', 'stardust',
    'paradise', 'simplify', 'welcome', 'protocol', 'hexagon', 'confession',
    'interstellar', 'enhanced', 'memory', 'quality', 'interval', 'tonality',
    'oblivion', 'primal', 'shuttle', 'rude', 'broke', 'a', 'v', 'program',
    'chronic', 'modus', 'atelier', 'riot', 'sleepless', 'automata', 'citrus',
    'celsius', 'viper', 'virus', 'umpire', 'intensity', 'meanwhile', 'kingdom',
    'mithril', 'halcyon', 'disciple', 'lowly', 'proximity', 'lacuna', 'monta',
    'yosh', 'atw', 'ec2a', 'ncs', 'fsoe', 'uxn', 'ukf', 'ram', 'ridmic', 'yana',
    '1985', 'serenade', 'seikatsu', 'antithesys', 'futurized', 'play'
  ]);

  function normalizeLabelName(s) {
    return String(s || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
      .trim();
  }

  function stripLabelNoise(norm) {
    return String(norm || '')
      .replace(/^(?:(?:c|p)\s+)?(?:19|20)\d{2}\s+/i, '')
      .trim();
  }

  function stripTrailingLegalRegion(norm) {
    const s = String(norm || '').trim();
    if (!s) return '';
    const stripped = s.replace(LEGAL_REGION_TRAILING_RE, '').trim();
    return stripped || s;
  }

  function stripLabelSuffixes(norm) {
    return stripLabelNoise(norm)
      .replace(LABEL_SUFFIX_STRIP_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isDefaultStrictName(name) {
    const norm = normalizeLabelName(name);
    if (!norm) return true;
    const tokens = norm.split(/\s+/).filter(Boolean);
    if (tokens.length <= 1) return true;
    const core = stripLabelSuffixes(norm);
    if (!core) return true;
    const coreTokens = core.split(/\s+/).filter(Boolean);
    if (coreTokens.length === 1 && (core.length <= 4 || GENERIC_SINGLE_WORD_CORES.has(core))) {
      return true;
    }
    return false;
  }

  function entry(name, category, opts = {}) {
    const aliases = Array.from(new Set([name, ...(opts.aliases || [])].map(s => String(s || '').trim()).filter(Boolean)));
    const extraLabelQueries = Array.from(new Set((opts.extraLabelQueries || []).map(s => String(s || '').trim()).filter(Boolean)));
    const artistQueries = Array.from(new Set((opts.artistQueries || []).map(s => String(s || '').trim()).filter(Boolean)));
    const releaseDayPrior = Array.isArray(opts.prior) && opts.prior.length === 7 ? opts.prior.slice() : PRIOR_DEFAULT.slice();
    const excludePatterns = Array.isArray(opts.excludePatterns) ? opts.excludePatterns.slice() : [];
    const defaultStrict = isDefaultStrictName(name);
    const strictMatch = opts.strictMatch !== undefined
      ? Boolean(opts.strictMatch)
      : (opts.exactOnly !== undefined ? Boolean(opts.exactOnly) : (opts.strictSuffix ? true : defaultStrict));
    const exactOnly = opts.exactOnly !== undefined ? Boolean(opts.exactOnly) : strictMatch;
    const strictSuffix = Boolean(opts.strictSuffix || strictMatch || exactOnly);
    const compilationLabel = Boolean(opts.compilationLabel);
    return {
      name,
      category,
      aliases,
      extraLabelQueries,
      artistQueries,
      releaseDayPrior,
      excludePatterns,
      strictMatch,
      exactOnly,
      strictSuffix,
      compilationLabel
    };
  }

  const RAW_CATALOG = [
    // ===== Melodic Bass / Future Bass =====
    entry('Ufality', 'melodic-bass', { strictMatch: true, exactOnly: true }),
    entry('Stardust', 'melodic-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Stardust'],
      excludePatterns: [
        /\bstardust\s+(?:music|records|recordings|recording|audio|sound|sounds|group|digital|entertainment)\b/i,
        /\bstardust\s*[-–—]/i,
        /\bbecause\s+music\b/i
      ]
    }),
    entry('Sizeland', 'melodic-bass', { strictMatch: true, exactOnly: true }),
    entry('ARWV', 'melodic-bass', { strictMatch: true, exactOnly: true }),
    entry('Arctic Empire', 'melodic-bass'),
    entry('Paradise Music', 'melodic-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Paradise Music', 'Paradise Music Group'],
      extraLabelQueries: ['Paradise Music Group'],
      excludePatterns: [/\bparadise\s+worldwide\b/i, /\bparadise\s+sound\s+system\b/i, /\bhot\s+creations\b/i]
    }),
    entry('Future Bass Records', 'melodic-bass', { strictMatch: true, exactOnly: true }),
    entry('Ophelia Records', 'melodic-bass', {
      prior: PRIOR_FRI_HEAVY,
      aliases: ['Ophelia Records', 'Ophelia'],
      compilationLabel: true
    }),
    entry('Heaven Sent', 'melodic-bass', {
      prior: PRIOR_FRI_HEAVY,
      strictMatch: true,
      exactOnly: true,
      aliases: ['Heaven Sent', 'Heaven Sent / Insomniac']
    }),
    entry('SQUAD Nation', 'melodic-bass', { strictMatch: true, exactOnly: true }),
    entry('Nightblue Music', 'melodic-bass'),
    entry('Spiration Music', 'melodic-bass', { aliases: ['Spiration Music', 'Spiration'], extraLabelQueries: ['Spiration'] }),
    entry('Recursive Recordings', 'melodic-bass'),
    entry('Jupita', 'melodic-bass', { strictMatch: true, exactOnly: true }),
    entry('Outertone', 'melodic-bass', { strictMatch: true, exactOnly: true }),
    entry('Bass Boost', 'melodic-bass', {
      strictMatch: true,
      exactOnly: true,
      excludePatterns: [/\bbass\s+boosted\b/i]
    }),
    entry('Melodic Bassment Records', 'melodic-bass'),
    entry('Bass Rebels Records', 'melodic-bass', { aliases: ['Bass Rebels Records', 'Bass Rebels'] }),
    entry('Starling EDM', 'melodic-bass'),
    entry('FreeMusicWave', 'melodic-bass', { strictMatch: true, exactOnly: true }),
    entry('INVIBES Recordings', 'melodic-bass'),
    entry('Exuvium Records', 'melodic-bass'),
    entry('Jade City Records', 'melodic-bass'),
    entry('Flight Zone Records', 'melodic-bass'),
    entry('Seeking Blue', 'melodic-bass', { aliases: ['Seeking Blue', 'Seeking Blue Records'], extraLabelQueries: ['Seeking Blue Records'] }),
    entry('Lost In Dreams Records', 'melodic-bass', { aliases: ['Lost In Dreams Records', 'Lost In Dreams'], prior: PRIOR_FRI_HEAVY }),
    entry('bitbird', 'melodic-bass', { prior: PRIOR_FRI_HEAVY, strictMatch: true, exactOnly: true }),
    entry('Proximity', 'melodic-bass', { prior: PRIOR_MULTI_DAY, strictMatch: true, exactOnly: true }),
    entry('Lacuna', 'melodic-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Lacuna', 'Lacuna Recordings', 'Lacuna Recs'],
      extraLabelQueries: ['Lacuna Recordings', 'Lacuna Recs'],
      excludePatterns: [/\blacuna\s+coil\b/i, /\blacuna\s+inc\b/i],
      prior: PRIOR_FRI_HEAVY
    }),

    // ===== Dubstep / Bass / Riddim =====
    entry('Disciple', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Disciple', 'Disciple Recordings', 'Disciple Round Table'],
      extraLabelQueries: ['Disciple Recordings', 'Disciple Round Table'],
      compilationLabel: true,
      prior: PRIOR_TUE_FRI
    }),
    entry('Killed It!', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Killed It!', 'Killed It'],
      extraLabelQueries: ['Killed It'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('TELEFUZZ', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['TELEFUZZ', 'Telefuzz'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Subsidia', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Subsidia', 'Subsidia Records'],
      extraLabelQueries: ['Subsidia Records'],
      compilationLabel: true,
      prior: PRIOR_TUE_WED
    }),
    entry('Deadbeats', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Deadbeats', 'Deadbeats Acquisition UMC'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Bassrush', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Bassrush', 'Bassrush Records'],
      extraLabelQueries: ['Bassrush Records'],
      compilationLabel: true,
      prior: PRIOR_THU_FRI
    }),
    entry('Kannibalen Records', 'dubstep-bass', { compilationLabel: true, prior: PRIOR_TUE_FRI }),
    entry('Cyclops Recordings', 'dubstep-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Halcyon', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Halcyon', 'HALCYON', 'Halcyon LV'],
      extraLabelQueries: ['Halcyon LV'],
      excludePatterns: [/\bhalcyon\s+veil\b/i, /\bhalcyon\s+records\s+uk\b/i],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('WAKAAN', 'dubstep-bass', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Rude Service', 'dubstep-bass', { strictMatch: true, exactOnly: true, prior: PRIOR_FRI_HEAVY }),
    entry('Memory Palace', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Memory Palace', 'Memory Palace Records'],
      extraLabelQueries: ['Memory Palace Records'],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Sable Valley Records', 'dubstep-bass', {
      aliases: ['Sable Valley Records', 'Sable Valley'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('NIGHTMODE', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['NIGHTMODE', 'Nightmode'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Quality Goods Records', 'dubstep-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Noiseporn', 'dubstep-bass', { strictMatch: true, exactOnly: true }),
    entry('Frostfyre Records', 'dubstep-bass', { compilationLabel: true }),
    entry('Simplify Recordings', 'dubstep-bass', { strictMatch: true, exactOnly: true }),
    entry('Rushdown', 'dubstep-bass', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_THU_FRI }),
    entry('Welcome Records', 'dubstep-bass', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Play Me Records', 'dubstep-bass', { strictMatch: true, exactOnly: true }),
    entry('Circus Records', 'dubstep-bass', { compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Port Zero', 'dubstep-bass', { strictMatch: true, exactOnly: true, compilationLabel: true }),
    entry('Lunar Bass Records', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      excludePatterns: [/\borigin\s*unknown\b/i]
    }),
    entry('Mugic.us Records', 'dubstep-bass', {
      aliases: ['Mugic.us', 'Mugic.us Records'],
      extraLabelQueries: ['Mugic.us'],
      prior: PRIOR_MULTI_DAY
    }),
    entry('Jadu Dala', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Jadu Dala', 'Jadū Dala'],
      extraLabelQueries: ['Jadū Dala']
    }),
    entry('HellCat Media', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['HellCat Media', 'HellCat Music'],
      extraLabelQueries: ['HellCat Music'],
      excludePatterns: [/\bhellcat\s*records\b/i, /\btim\s*armstrong\b/i]
    }),
    entry('Light New Fires', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Light New Fires', 'LIGHT NEW FIRES: DISCOVERY'],
      compilationLabel: true
    }),
    entry('Drama Club Recordings', 'dubstep-bass'),
    entry('Neoluminum', 'dubstep-bass', { strictMatch: true, exactOnly: true }),
    entry('Reinelex Records', 'dubstep-bass'),
    entry('The Half Heart Project', 'dubstep-bass', { compilationLabel: true }),
    entry('Unbeyond Anthologies', 'dubstep-bass'),
    entry('Oblivion Audio', 'dubstep-bass', { strictMatch: true, exactOnly: true, compilationLabel: true }),
    entry('Interval Audio', 'dubstep-bass', { strictMatch: true, exactOnly: true, compilationLabel: true }),
    entry('Full Flex Audio', 'dubstep-bass'),
    entry('Shuttle Recs', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Shuttle Recs', 'Shuttle Records'],
      extraLabelQueries: ['Shuttle Records'],
      excludePatterns: [/^shuttle$/i],
      compilationLabel: true
    }),
    entry('Frozen Fox Records', 'dubstep-bass'),
    entry('Mithril Records', 'dubstep-bass', { strictMatch: true, exactOnly: true, compilationLabel: true }),
    entry('Gravitas Recordings', 'dubstep-bass'),
    entry('Odyzey Music', 'dubstep-bass'),
    entry('HQThree Records', 'dubstep-bass', { compilationLabel: true }),
    entry('MorFlo Records', 'dubstep-bass'),
    entry('MONTA', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['MONTA', 'Monta Records'],
      extraLabelQueries: ['Monta Records'],
      excludePatterns: [/\bmontana\b/i, /\bmontage\b/i, /\bmontauk\b/i]
    }),
    entry('BREAK ROOM', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['BREAK ROOM', 'Break Room'],
      excludePatterns: [/\bbreak\s+room.*podcast\b/i]
    }),
    entry('broke', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['broke', 'Broke Records'],
      extraLabelQueries: ['Broke Records'],
      excludePatterns: [/\bbroken\b/i, /\bbroker\b/i]
    }),
    entry('DirtySnatcha Records', 'dubstep-bass'),
    entry('Basscapital Recs', 'dubstep-bass', { compilationLabel: true }),
    entry('A Records', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      excludePatterns: [/\bbrian\s+jonestown\b/i, /\banton\s+newcombe\b/i]
    }),
    entry('High Caliber Records', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      excludePatterns: [/\bchicano\b/i, /\bwest\s+coast\s+rap\b/i]
    }),
    entry('Bad Medic Records', 'dubstep-bass'),
    entry('Sounds Of Mayhem', 'dubstep-bass', { strictMatch: true, exactOnly: true }),
    entry('Bass Darkness', 'dubstep-bass', { strictMatch: true, exactOnly: true }),
    entry('Antithesys Records', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      excludePatterns: [/\bhardstyle\b/i, /\bhard\s+trance\b/i]
    }),
    entry('PRIMAL RECORDS', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['PRIMAL RECORDS', 'Primal Records'],
      excludePatterns: [/\bprimal\s+scream\b/i, /\bpsy[-\s]?trance\b/i, /\bprimal\s+recordings\b/i]
    }),
    entry('Seikatsu Records', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      excludePatterns: [/\bfree\s+jazz\b/i, /\bimprovised\s+music\b/i],
      compilationLabel: true
    }),
    entry('Bite This!', 'dubstep-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Bite This!', 'Bite This'],
      extraLabelQueries: ['Bite This'],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Beat Intelligence Network', 'dubstep-bass'),
    entry('Gud Vibrations', 'dubstep-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Trippy Bee Records', 'dubstep-bass'),

    // ===== DnB / Jungle / Neuro =====
    entry('DnB Allstars Records', 'dnb', {
      aliases: ['DnB Allstars Records', 'DnB Allstars'],
      extraLabelQueries: ['DnB Allstars'],
      artistQueries: ['DnB Allstars'],
      compilationLabel: true,
      prior: PRIOR_THU_FRI
    }),
    entry('Hospital Records', 'dnb', {
      aliases: ['Hospital Records', 'Take Me To The Hospital / DeVice', 'Med School'],
      extraLabelQueries: ['Med School'],
      compilationLabel: true,
      prior: PRIOR_THU_FRI
    }),
    entry('Liquicity', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Liquicity', 'Liquicity Records'],
      extraLabelQueries: ['Liquicity Records'],
      compilationLabel: true,
      prior: PRIOR_THU_FRI
    }),
    entry('UKF', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['UKF', 'UKF Music', 'UKF Drum & Bass'],
      extraLabelQueries: ['UKF Drum & Bass'],
      artistQueries: ['UKF'],
      compilationLabel: true,
      prior: PRIOR_THU_FRI
    }),
    entry('Dark Machine Recs', 'dnb', {
      aliases: ['Dark Machine Recs', 'Dark Machine Records', 'Dark Machine'],
      extraLabelQueries: ['Dark Machine Records'],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Darkshire Sound', 'dnb', { aliases: ['Darkshire Sound', 'Darkshire'], prior: PRIOR_THU_FRI }),
    entry('V Recordings', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['V Recordings', 'Liquid V', 'Chronic', 'V Recs'],
      extraLabelQueries: ['Liquid V', 'V Recs'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Fokuz Recordings', 'dnb', {
      aliases: ['Fokuz Recordings', 'Fokuz'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Sofa Sound', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Sofa Sound', 'Sofa Sound Bristol'],
      extraLabelQueries: ['Sofa Sound Bristol'],
      prior: PRIOR_THU_FRI
    }),
    entry('Elevate Records', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Elevate Records', 'Elevate Records (UK)'],
      excludePatterns: [/\belevate\s*[-–—]\s*records\b/i, /^elevate$/i],
      strictSuffix: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('DeVice', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['DeVice', 'DeVice Records', 'Take Me To The Hospital / DeVice'],
      extraLabelQueries: ['DeVice Records'],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Wobbles & Waffles', 'dnb', { aliases: ['Wobbles & Waffles', 'Wobbles and Waffles'], prior: PRIOR_FRI_HEAVY }),
    entry('Galacy Records', 'dnb', { aliases: ['Galacy Records', 'Galacy'], prior: PRIOR_THU_FRI }),
    entry('Soulvent Records', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Shogun Audio', 'dnb', { compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Critical Music', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Critical Music', 'Critical Recordings'],
      extraLabelQueries: ['Critical Recordings'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('RAM Records', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['RAM Records', 'Ram Records', 'Program'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Eatbrain', 'dnb', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Vision Recordings', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Vision Recordings', 'VISION'],
      excludePatterns: [/\bvision\s+records\b/i],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Neosignal', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Neosignal', 'Neosignal Recordings'],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Virus Recordings', 'dnb', { strictMatch: true, exactOnly: true, prior: PRIOR_FRI_HEAVY }),
    entry('Metalheadz', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Metalheadz', 'Metalheadz Platinum'],
      extraLabelQueries: ['Metalheadz Platinum'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Spearhead Records', 'dnb', { compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Integral Records', 'dnb', { strictMatch: true, exactOnly: true, prior: PRIOR_FRI_HEAVY }),
    entry('Dispatch Recordings', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Dispatch Recordings', 'Dispatch LTD'],
      extraLabelQueries: ['Dispatch LTD'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('1985 Music', 'dnb', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Playaz Recordings', 'dnb', {
      aliases: ['Playaz Recordings', 'Real Playaz'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Born On Road', 'dnb', { compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Low Down Deep', 'dnb', {
      aliases: ['Low Down Deep', 'Low Down Deep Recordings'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Sleepless Music', 'dnb', { strictMatch: true, exactOnly: true, prior: PRIOR_FRI_HEAVY }),
    entry('Hanzom Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Evolution Chamber', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Korsakov Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('SINE Audio', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Four Corners Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Citrus Recordings', 'dnb', { strictMatch: true, exactOnly: true, prior: PRIOR_FRI_HEAVY }),
    entry('Celsius Recordings', 'dnb', { strictMatch: true, exactOnly: true, prior: PRIOR_FRI_HEAVY }),
    entry('Pilot.', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Pilot.', 'Pilot'],
      excludePatterns: [/\bpilot\s+records\b/i],
      prior: PRIOR_TUE_FRI
    }),
    entry('High Tea Music', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('DNBB Records', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Viper Recordings', 'dnb', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Paperfunk Recordings', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Delta9 Recordings', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Automata Music', 'dnb', { strictMatch: true, exactOnly: true }),
    entry('Flexout Audio', 'dnb', { compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Symmetry Recordings', 'dnb', { strictMatch: true, exactOnly: true, prior: PRIOR_FRI_HEAVY }),
    entry('GLITCH.', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['GLITCH.', 'GLITCH. Records'],
      extraLabelQueries: ['GLITCH. Records'],
      excludePatterns: [/\bglitch\s+mob\b/i, /\bglitch\s+hop\b/i]
    }),
    entry('RIOT RECORDS', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['RIOT RECORDS', 'Riot Records'],
      excludePatterns: [/\bgolden\s+robot\b/i, /\briot\s+games\b/i]
    }),
    entry('play:music', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['play:music', 'play:musik', 'Play:Musik'],
      extraLabelQueries: ['play:musik']
    }),
    entry('DnB Doctor.', 'dnb', { aliases: ['DnB Doctor.', 'DnB Doctor'] }),
    entry('Souped Up Records', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Neksus Sound', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('Gunsta Records', 'dnb', { prior: PRIOR_FRI_HEAVY }),
    entry('MODUS', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['MODUS'],
      excludePatterns: [
        /\bmodus\s+(?:records|recordings|recording|music|audio|sound|sounds|group|digital|entertainment)\b/i,
        /\bmodus\s*[-–—]/i
      ],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Blackout Music NL', 'dnb', {
      aliases: ['Blackout Music NL', 'Blackout Music'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Overview Music', 'dnb', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Let Them Cook Records', 'dnb'),
    entry('Ridmic', 'dnb', { strictMatch: true, exactOnly: true }),
    entry('4 Jungle Records', 'dnb'),
    entry('Motive Hunter Audio', 'dnb'),
    entry('YANA Music', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['YANA Music', 'You Are Not Alone Music'],
      extraLabelQueries: ['You Are Not Alone Music']
    }),
    entry('FRAKTVRED', 'dnb', { strictMatch: true, exactOnly: true }),
    entry('Elephant Trunk', 'dnb', { strictMatch: true, exactOnly: true }),
    entry('Salia Sounds', 'dnb', { strictMatch: true, exactOnly: true }),
    entry('Kingdom Audio', 'dnb', { strictMatch: true, exactOnly: true }),
    entry('West Cove Recordings', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      excludePatterns: [/\bwild\s*cove\b/i]
    }),
    entry('Sky Bass Records', 'dnb'),
    entry('LVLD Music', 'dnb'),
    entry('DEEPNAS', 'dnb', { strictMatch: true, exactOnly: true }),
    entry('Manifest', 'dnb', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Manifest', 'Manifest DNB'],
      extraLabelQueries: ['Manifest DNB'],
      excludePatterns: [/\bmanifest\s*(?:records|recordings|music|audio)\b/i, /\b(?:metal|hip[-\s]?hop|rap)\b/i]
    }),
    entry('IX Recorders', 'dnb'),

    // ===== UK Bass / Garage / Grime =====
    entry('YosH', 'uk-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['YosH', 'Yosh Bass', 'YosH Records'],
      extraLabelQueries: ['Yosh Bass', 'YosH Records'],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Crucast', 'uk-bass', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Night Bass', 'uk-bass', {
      aliases: ['Night Bass', 'Night Bass Records'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('3000 Bass', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Deeprot', 'uk-bass', { strictMatch: true, exactOnly: true, prior: PRIOR_FRI_HEAVY }),
    entry('Chip Butty Records', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('ATW Records', 'uk-bass', { strictMatch: true, exactOnly: true, prior: PRIOR_FRI_HEAVY }),
    entry('EC2A', 'uk-bass', { strictMatch: true, exactOnly: true, aliases: ['EC2A', 'ec2a'], prior: PRIOR_FRI_HEAVY }),
    entry('Kiwi Rekords', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),
    entry('Time Is Now', 'uk-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Time Is Now', 'Shall Not Fade / Time Is Now'],
      extraLabelQueries: ['Shall Not Fade / Time Is Now'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Scuffed Recordings', 'uk-bass', { prior: PRIOR_FRI_HEAVY }),

    // ===== House / Trance / Mainstream EDM =====
    entry('Monstercat', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Monstercat', 'Monstercat Silk', 'Monstercat Instinct', 'Monstercat Uncaged'],
      extraLabelQueries: ['Monstercat Silk'],
      compilationLabel: true,
      prior: PRIOR_MULTI_DAY
    }),
    entry('NCS', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['NCS', 'NoCopyrightSounds'],
      extraLabelQueries: ['NoCopyrightSounds'],
      compilationLabel: true,
      prior: PRIOR_MULTI_DAY
    }),
    entry('AVA Recordings', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Thrive Music', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('This Never Happened', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Enhanced', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Enhanced', 'Enhanced Music', 'Enhanced Recordings', 'Enhanced Progressive'],
      extraLabelQueries: ['Enhanced Music', 'Enhanced Recordings', 'Enhanced Progressive'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Anjunadeep', 'house-trance', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_TUE_FRI }),
    entry('Anjunabeats', 'house-trance', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_TUE_FRI }),
    entry('mau5trap', 'house-trance', { strictMatch: true, exactOnly: true, compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Armada', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Armada Music', 'Armada', 'Armada Captivating', 'Armada Music Albums'],
      extraLabelQueries: ['Armada Music'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Meanwhile Recordings', 'house-trance', { strictMatch: true, exactOnly: true }),
    entry('Intensity Recordings', 'house-trance', { strictMatch: true, exactOnly: true }),
    entry('Edm Mania Recordings', 'house-trance'),
    entry('Umpire Records', 'house-trance', { strictMatch: true, exactOnly: true }),
    entry('Solvana Records', 'house-trance'),
    entry('frequency fifty six', 'house-trance'),
    entry('Dim Mak', 'house-trance', {
      aliases: ['Dim Mak', 'Dim Mak Records'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('The MasterBeat Project', 'house-trance'),
    entry('The MasterBeat Horizon', 'house-trance'),
    entry('IN / ROTATION', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['IN / ROTATION', 'IN/ROTATION'],
      extraLabelQueries: ['IN/ROTATION'],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Insomniac Records', 'house-trance', { compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('FSOE', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['FSOE', 'Future Sound of Egypt'],
      extraLabelQueries: ['Future Sound of Egypt'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Confession', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Confession', 'Confession Music'],
      extraLabelQueries: ['Confession Music'],
      excludePatterns: [/\bconfessions?\b.*\b(?:ost|soundtrack|live|acoustic)\b/i],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Black hole Recordings', 'house-trance', {
      aliases: ['Black hole Recordings', 'Black Hole Recordings'],
      compilationLabel: true,
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Interstellar', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Interstellar', 'Interstellar Recordings'],
      extraLabelQueries: ['Interstellar Recordings'],
      excludePatterns: [/\bhans\s*zimmer\b/i, /\bsoundtrack\b/i, /\bost\b/i, /\bmotion\s+picture\b/i],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('Hypersia Records', 'house-trance'),
    entry('STMPD RCRDS', 'house-trance', { prior: PRIOR_FRI_HEAVY }),
    entry('Revealed Recordings', 'house-trance', { compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Hexagon', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Hexagon', 'HEXAGON', 'HEXAGON Music'],
      extraLabelQueries: ['HEXAGON Music'],
      prior: PRIOR_FRI_HEAVY
    }),
    entry('MNTN Records', 'house-trance'),
    entry('FeelQ Recordings', 'house-trance'),
    entry('Legion Records', 'house-trance', { strictMatch: true, exactOnly: true }),
    entry('Scan Records', 'house-trance', { strictMatch: true, exactOnly: true }),
    entry('Protocol Recordings', 'house-trance', { strictMatch: true, exactOnly: true, prior: PRIOR_FRI_HEAVY }),
    entry('Atelier Records', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      excludePatterns: [/\bl['’]atelier\s+records\b/i]
    }),
    entry('Euphonix Recordings', 'house-trance'),
    entry('Tonality', 'house-trance', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Tonality', 'Tonality Recordings'],
      extraLabelQueries: ['Tonality Recordings'],
      excludePatterns: [/\btonality.*theory\b/i, /\btonal\s+balance\b/i]
    }),
    entry('More Bass More Good', 'house-trance'),
    entry('High Resistance', 'house-trance', { strictMatch: true, exactOnly: true }),
    entry('Eons Away Label', 'house-trance'),
    entry('Futurized Records', 'house-trance', { strictMatch: true, exactOnly: true }),
    entry('The QR Network', 'house-trance'),

    // ===== Asian Bass / Doujin / Electronic =====
    entry('UXN', 'asian-bass', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['UXN', 'UXN Label'],
      extraLabelQueries: ['UXN Label']
    }),
    entry('Asahi Crew', 'asian-bass'),
    entry('MOTTO MUSIC', 'asian-bass'),
    entry('MEGAREX', 'asian-bass', { strictMatch: true, exactOnly: true, compilationLabel: true }),
    entry('HARDCORE TANO*C', 'asian-bass', { compilationLabel: true }),
    entry('Diverse System', 'asian-bass', { compilationLabel: true }),
    entry('Trekkie Trax', 'asian-bass', { aliases: ['Trekkie Trax', 'TREKKIE TRAX'], compilationLabel: true }),

    // ===== Indie Electronic / Wave =====
    entry('Lowly', 'indie-electronic', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Lowly', 'Lowly Palace'],
      extraLabelQueries: ['Lowly Palace'],
      prior: PRIOR_MULTI_DAY
    }),
    entry('Emotions Control Music', 'indie-electronic'),
    entry('Future Classic', 'indie-electronic', { compilationLabel: true, prior: PRIOR_FRI_HEAVY }),
    entry('Serenadé Music', 'indie-electronic', {
      strictMatch: true,
      exactOnly: true,
      aliases: ['Serenadé Music', 'Serenade Music'],
      extraLabelQueries: ['Serenade Music'],
      excludePatterns: [/\bvinyl\s*group\b/i, /\bsmart\s*formats\b/i]
    })
  ];

  // Deduplicate catalog by normalized name while merging aliases/queries/flags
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
    existing.strictMatch = Boolean(existing.strictMatch || item.strictMatch);
    existing.exactOnly = Boolean(existing.exactOnly || item.exactOnly);
    existing.strictSuffix = Boolean(existing.strictSuffix || item.strictSuffix);
    existing.compilationLabel = Boolean(existing.compilationLabel || item.compilationLabel);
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

  function matchesExcludePattern(pattern, rawText) {
    if (!pattern || !rawText) return false;
    if (pattern instanceof RegExp) return pattern.test(rawText);
    return rawText.toLowerCase().includes(String(pattern).toLowerCase());
  }

  function isStrictLabelEntry(catalogEntry) {
    if (!catalogEntry || typeof catalogEntry !== 'object') return true;
    if (catalogEntry.exactOnly || catalogEntry.strictMatch || catalogEntry.strictSuffix) return true;
    if (Array.isArray(catalogEntry.excludePatterns) && catalogEntry.excludePatterns.length > 0) return true;
    return isDefaultStrictName(catalogEntry.name);
  }

  function matchesLabelEntry(catalogEntry, spotifyLabel, queryKind = 'label') {
    const rawSp = String(spotifyLabel || '').trim();
    const excludePatterns = Array.isArray(catalogEntry?.excludePatterns) ? catalogEntry.excludePatterns : [];

    if (rawSp) {
      for (const pat of excludePatterns) {
        if (matchesExcludePattern(pat, rawSp)) return false;
      }
    }

    if (queryKind === 'artist') return true;

    const normSp = normalizeLabelName(rawSp);
    const sp = stripLabelNoise(normSp) || normSp;
    if (!sp) {
      // Never blindly pass missing/empty meta.label for strict, single-word, or homonym labels
      return !isStrictLabelEntry(catalogEntry);
    }

    const rawSegments = Array.from(new Set([
      rawSp,
      ...rawSp.split(/[\/|;]+/)
    ].map(s => String(s || '').trim()).filter(Boolean)));

    const rawCandidates = [catalogEntry?.name, ...(catalogEntry?.aliases || []), ...(catalogEntry?.extraLabelQueries || [])]
      .map(s => String(s || '').trim())
      .filter(Boolean);
    const catalogHasHyphen = rawCandidates.some(s => /[-–—]/.test(s));
    const hyphenGenericSuffixRe = /\b[a-z0-9]+\s*[-–—]\s*(?:records|recordings|recording|music|audio|recs)\b/i;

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
      const nSeg = normalizeLabelName(rawSeg);
      if (!nSeg) continue;
      const noiseStripped = stripLabelNoise(nSeg) || nSeg;
      const forms = Array.from(new Set([
        nSeg,
        noiseStripped,
        stripTrailingLegalRegion(nSeg),
        stripTrailingLegalRegion(noiseStripped)
      ].filter(Boolean)));
      spSegments.push(forms);
    }
    if (!spSegments.length) return false;

    const entryIsStrict = isStrictLabelEntry(catalogEntry);
    const candidates = Array.from(new Set(
      rawCandidates.map(s => normalizeLabelName(s)).filter(Boolean)
    ));

    for (const cand of candidates) {
      const candStrict = entryIsStrict || isDefaultStrictName(cand);
      const candRecMatch = cand.match(RECORDING_SUFFIX_TRAILING_RE);
      const candRecCore = candRecMatch ? cand.slice(0, candRecMatch.index).trim() : '';

      for (const forms of spSegments) {
        for (const sf of forms) {
          // 1. Exact normalized match after optional leading copyright/year and trailing legal/region entity strip
          if (sf === cand) return true;

          // 2. For non-strict multi-word labels that explicitly carry a recording suffix
          //    (records/recordings/recording/recs), allow equivalent recording-suffix variants
          //    on the identical multi-word core. NEVER match <Name> Music / <Name> Records
          //    when the catalog entry/aliases do not carry that suffix.
          if (!candStrict && candRecCore && candRecCore.length >= 8 && candRecCore.includes(' ')) {
            const sfRecMatch = sf.match(RECORDING_SUFFIX_TRAILING_RE);
            if (sfRecMatch) {
              const sfRecCore = sf.slice(0, sfRecMatch.index).trim();
              if (sfRecCore === candRecCore) return true;
            }
          }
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

  function buildCompilationFallbackQueries(catalogEntry, opts = {}) {
    const e = (typeof catalogEntry === 'string') ? findCatalogEntry(catalogEntry) : catalogEntry;
    const name = String(e?.name || '').trim();
    if (!name || /\b(label|year|tag|upc|isrc|genre|artist|album|track):/i.test(name)) return [];

    const rangeDays = Math.max(1, Number(opts.rangeDays || 1));
    const yearQ = String(opts.yearQuery || '');
    const mode = String(opts.mode || 'smart');
    const heatTier = String(opts.heatTier || 'warm');
    const alreadyRan = new Set((opts.ranQueries || []).map(q => String(q || '').trim()));
    const candidates = Array.isArray(opts.candidates) ? opts.candidates : [];

    let singleCount = 0;
    let albumCount = 0;
    let compCount = 0;
    for (const c of candidates) {
      const it = c?.item || c;
      const t = String(it?.album_type || '').toLowerCase();
      if (t === 'compilation') compCount++;
      else if (t === 'album') albumCount++;
      else if (t === 'single') singleCount++;
    }

    const out = [];
    const seen = new Set(alreadyRan);
    const pushFallback = (q, maxPages = 1) => {
      const cleanQ = String(q || '').trim();
      if (!cleanQ || seen.has(cleanQ)) return;
      seen.add(cleanQ);
      out.push({ q: cleanQ, kind: 'label', maxPages, skipDateFilter: false });
    };

    const hasYearQueryRan = Boolean(yearQ && Array.from(alreadyRan).some(q => q.includes(yearQ)));
    const isCompLabel = Boolean(e?.compilationLabel);

    if (rangeDays <= 14) {
      const needMissFallback = candidates.length === 0 && heatTier !== 'cold';
      const needSingleYearFallback = singleCount >= 1 && (compCount + albumCount) === 0;
      if (yearQ && !hasYearQueryRan && (needMissFallback || needSingleYearFallback)) {
        pushFallback(`label:"${name}"${yearQ}`, needSingleYearFallback ? 2 : 1);
      }
      // Targeted Various Artists compilation discovery:
      // Surfaces parent VA compilations that Spotify's label search often buries behind loose singles.
      const needVaCompQuery = compCount === 0 && (
        singleCount >= 1
        || (isCompLabel && (heatTier !== 'cold' || mode === 'full'))
      );
      if (needVaCompQuery) {
        pushFallback(`artist:"Various Artists" label:"${name}" tag:new`, 1);
        if (yearQ && (singleCount >= 2 || (isCompLabel && mode === 'full'))) {
          pushFallback(`artist:"Various Artists" label:"${name}"${yearQ}`, 1);
        }
      }
    } else if (yearQ && compCount === 0 && (singleCount >= 1 || isCompLabel)) {
      pushFallback(`artist:"Various Artists" label:"${name}"${yearQ}`, 1);
    }

    return out;
  }

  function getReleaseTypeRank(item) {
    const t = String(item?.album_type || '').toLowerCase();
    if (t === 'compilation') return 3;
    if (t === 'album') return 2;
    return 1;
  }

  function compareReleasePriority(a, b) {
    const da = String(a?.release_date || '');
    const db = String(b?.release_date || '');
    if (da && db && da !== db) return db.localeCompare(da);
    const rankDiff = getReleaseTypeRank(b) - getReleaseTypeRank(a);
    if (rankDiff !== 0) return rankDiff;
    const trackDiff = Number(b?.total_tracks || 0) - Number(a?.total_tracks || 0);
    if (trackDiff !== 0) return trackDiff;
    return Number(b?.publishTime || 0) - Number(a?.publishTime || 0);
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
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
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

  function hasWordBoundaryPhrase(haystack, needle) {
    if (!haystack || !needle) return false;
    return (` ${haystack} `).includes(` ${needle} `);
  }

  function artistsMatch(sa, na) {
    if (!sa || !na) return false;
    if (na === sa) return true;
    if (tokenJaccard(sa, na) >= 0.7) return true;
    const minLen = Math.min(na.length, sa.length);
    const maxLen = Math.max(na.length, sa.length);
    if (minLen >= 4 && (minLen / maxLen) >= 0.55) {
      if (hasWordBoundaryPhrase(na, sa) || hasWordBoundaryPhrase(sa, na)) return true;
    }
    return false;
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
    const spLabelRaw = String(spItem?.matchedLabel || spItem?.label || '').trim();
    const spLabelEntry = spLabelRaw ? findCatalogEntry(spLabelRaw) : null;

    let matchedArtists = 0;
    if (spArtists.length && ncmArtists.length) {
      for (const sa of spArtists) {
        if (isVaArtist(sa) && ncmIsVA) {
          matchedArtists++;
          continue;
        }
        if (ncmArtists.some(na => artistsMatch(sa, na))) {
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
    const ncmCompanyRaw = String(ncmAlbum?.company || '').trim();
    const ncmCompany = normalizeLabelName(ncmCompanyRaw);
    if (spLabelEntry && ncmCompany) {
      if (matchesLabelEntry(spLabelEntry, ncmCompanyRaw, 'label')) {
        labelScore = 0.05;
      }
    } else if (spLabelRaw && ncmCompany) {
      const spLabel = normalizeLabelName(spLabelRaw);
      if (spLabel && (ncmCompany === spLabel || (Math.min(spLabel.length, ncmCompany.length) >= 5 && (hasWordBoundaryPhrase(ncmCompany, spLabel) || hasWordBoundaryPhrase(spLabel, ncmCompany))))) {
        labelScore = 0.05;
      }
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
    stripLabelNoise,
    stripTrailingLegalRegion,
    stripLabelSuffixes,
    isStrictLabelEntry,
    matchesLabelEntry,
    buildLabelQueries,
    buildCompilationFallbackQueries,
    compareReleasePriority,
    computeDayHeat,
    planLabelScanOrder,
    recordObservedReleaseDates,
    mergeHeatmapSources,
    beijingWeekday,
    normalizeMusicText,
    scoreNcmAlbumMatch
  };
});
