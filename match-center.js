/**
 * DP World ILT20 - Match Center Page Controller (/match-center)
 *
 * Two views on one page:
 *   - /match-center/              -> Live / Upcoming / Recent list. Loads js/matches.js (same feed and cards as
 *                                    /schedule-fixtures-results); each card's "Match Centre" button links back here.
 *   - /match-center/?match=<id>   -> Match detail: header banner, current batters/bowlers, and the tabs
 *                                    Full Scorecard, Commentary, Wagon Wheel, Teams, Manhattan & Worm, Match Info.
 *                                    Optional #<tab> in the URL opens a tab (scorecard, commentary, wagon, teams, charts, info).
 *
 * Data:
 *   - Config: CONFIG_URL (assets/data/match-center.json): feed URLs, team logos/colours, refresh interval, primarySource.
 *   - Match:  Supports two priority modes via PRIMARY_DATA_SOURCE or config.primarySource:
 *             'scorecard' (current default):
 *                1. Legacy scorecard folder (config.feeds.scorecard, {matchId} replaced): scoreboard,
 *                   fullscorecard, commentary_1/2, wagonwheel, MatchInfoPartnership, read by mapScorecardFeeds().
 *                2. Fallback to the match data API (config.feeds.matchData, {competitionId}/{matchId}.json.gz).
 *                3. Fallback to competition fixtures.json.
 *             'unified' (can be reverted easily whenever the new .json.gz API is ready):
 *                1. The match data API (config.feeds.matchData, {competitionId}/{matchId}.json.gz).
 *                2. Fallback to legacy scorecard feeds.
 *                3. Fallback to competition fixtures.json.
 *             Both build the page's own shape and normalizeMatch() fills defaults; nothing else reads
 *             provider field names. ?match=sample opens config.sampleFeedUrl (a made-up match in the page's shape).
 *             See docs/match-center-page.md.
 *   - Live matches (match.status === 'live') re-fetch every config.liveRefreshSeconds and keep the open tab/filters.
 */

(function () {
  'use strict';

  const CONFIG_URL = '/assets/data/match-center.json';
  const LIST_SCRIPT = '/js/matches.js';
  const AVATAR_PLACEHOLDER = '/assets/belts/player-avatar-placeholder.svg';
  const TABS = ['scorecard', 'commentary', 'wagon', 'teams', 'charts', 'info'];
  const TABS_WITH_MINI = ['scorecard', 'commentary', 'wagon', 'teams'];

  const SAMPLE_ID = 'sample';
  // Tab switch (Figma Smart Animate): the lime pill slides and the panel cross-fades. Keep in step with css/match-center.css
  const TAB_ANIM_MS = 400;

  /**
   * Data Source Priority:
   * 'scorecard' : Primary = 6 legacy scorecard JSON feeds (scoreboard, fullscorecard, commentary, wagonwheel, MatchInfoPartnership)
   *               Fallback = Unified .json.gz match data API
   * 'unified'   : Primary = Unified .json.gz match data API (c21-match-data/limited/{compId}/{matchId}.json.gz)
   *               Fallback = 6 legacy scorecard JSON feeds
   *
   * Change this constant (or set "primarySource": "unified" in assets/data/match-center.json)
   * whenever you want to switch or revert the order back in the future.
   */
  const PRIMARY_DATA_SOURCE = 'scorecard'; // 'scorecard' | 'unified'

  const DEFAULT_CONFIG = {
    primarySource: PRIMARY_DATA_SOURCE,
    feeds: {
      primarySource: PRIMARY_DATA_SOURCE,
      matchData: 'https://d335mv6ndy2xyt.cloudfront.net/c21-match-data/limited/{competitionId}/{matchId}.json.gz',
      competitionId: '3822',
      scorecard: 'https://dz8zbd8amw7pd.cloudfront.net/mi-emirates/feeds/scorecard/{matchId}/',
      squad: '',
      playerImage: '',
      timeOffsetMinutes: -90,
      timezoneLabel: 'GST'
    },
    sampleFeedUrl: '/assets/data/match-center-sample.json',
    seasonNames: {},
    liveRefreshSeconds: 20,
    idleRefreshSeconds: 60,
    commentaryOversPerPage: 4,
    listUrl: '/match-center/',
    teams: {},
    teamAliases: {}
  };

  // Wagon wheel run buckets (colours match the design's filter chips)
  const RUN_BUCKETS = [
    { key: 'all', label: 'ALL' },
    { key: '0', label: '0s' },
    { key: '1', label: '1s' },
    { key: '2', label: '2s' },
    { key: '3', label: '3s' },
    { key: '4', label: '4s' },
    { key: '6', label: '6s' },
    { key: 'w', label: 'Wicket' }
  ];

  const COMMENTARY_EVENTS = [
    { key: 'all', label: 'ALL EVENTS' },
    { key: 'boundaries', label: 'BOUNDARIES' },
    { key: 'fours', label: 'FOURS' },
    { key: 'sixes', label: 'SIXES' },
    { key: 'wickets', label: 'WICKETS' },
    { key: 'extras', label: 'EXTRAS' }
  ];

  const ROLE_LABELS = {
    batter: 'Batter',
    bowler: 'Bowler',
    allrounder: 'All-Rounder',
    wicketkeeper: 'Wicket Keeper'
  };

  const SUB_TAGS = {
    impact: { code: 'IP', label: 'Impact Player' },
    replaced: { code: 'RP', label: 'Replaced Player' },
    concussion: { code: 'CS', label: 'Concussion Player' }
  };

  const state = {
    config: DEFAULT_CONFIG,
    matchId: '',
    compId: '',
    data: null,
    tab: 'scorecard',
    team: '',
    filtersOpen: false,
    filters: { event: 'all', batter: 'all', bowler: 'all' },
    wagonRuns: 'all',
    wagonSide: '',
    commentaryOvers: 4,
    expanded: '',
    refreshTimer: null,
    isUpdating: false,
    updateSeq: 0,
    lastAppliedSeq: 0,
    lastUpdated: null
  };

  const els = {};

  /**
   * Initialize Match Center Page: list view without ?match=, detail view with it
   */
  async function initMatchCenterPage() {
    const parsed = (typeof window.MatchUrl !== 'undefined' && window.MatchUrl.parseMatchUrl)
      ? window.MatchUrl.parseMatchUrl(window.location.pathname, window.location.search)
      : null;
    state.matchId = (parsed && parsed.matchId) ? parsed.matchId : '';
    if (!state.matchId) {
      const searchParams = new URLSearchParams(window.location.search);
      state.matchId = (searchParams.get('match') || searchParams.get('Matchid') || searchParams.get('matchid') || searchParams.get('id') || '').trim();
      if (!state.matchId) {
        const pathMatch = window.location.pathname.match(/\/match-center\/([0-9a-zA-Z_-]+)\/?$/);
        if (pathMatch && pathMatch[1] !== 'index.html' && pathMatch[1] !== 'match-center') {
          state.matchId = (typeof window.MatchUrl !== 'undefined') ? window.MatchUrl.decryptMatchId(pathMatch[1]) : pathMatch[1].trim();
        }
      }
    }
    const searchParams = new URLSearchParams(window.location.search);
    state.compId = (searchParams.get('competitionId') || searchParams.get('competitinId') || searchParams.get('competitionid') || searchParams.get('comp') || searchParams.get('compId') || searchParams.get('compid') || '').trim();

    if (state.matchId) {
      if (state.compId) {
        try { sessionStorage.setItem('mc_comp_' + state.matchId, state.compId); } catch (e) { }
      } else {
        try { state.compId = sessionStorage.getItem('mc_comp_' + state.matchId) || ''; } catch (e) { }
      }

      // Silently clean technical params from address bar without stripping clean path
      if (window.history && window.history.replaceState) {
        if (/(?:[?&])comp(?:etition)?id=/i.test(window.location.search)) {
          const cleanSearch = window.location.search.replace(/([?&])comp(?:etition)?id=[^&#]*/gi, '').replace(/^\?&/, '?').replace(/[?&]$/, '');
          const cleanUrl = `${window.location.pathname}${cleanSearch}${window.location.hash || ''}`;
          window.history.replaceState(null, '', cleanUrl);
        }
      }
    }

    if (!state.matchId) {
      loadListView();
      return;
    }

    els.result = document.getElementById('mcResult');
    els.banner = document.getElementById('mcBanner');
    els.meta = document.getElementById('mcMeta');
    els.message = document.getElementById('mcMessage');
    els.tabsWrap = document.getElementById('mcTabsWrap');
    els.tabs = document.getElementById('mcTabs');
    els.mini = document.getElementById('mcMini');
    els.panel = document.getElementById('mcPanel');
    els.back = document.getElementById('mcBack');

    state.config = await loadConfig();
    state.commentaryOvers = state.config.commentaryOversPerPage;
    if (els.back && state.config.listUrl) els.back.href = state.config.listUrl;

    const hashTab = window.location.hash.replace('#', '').toLowerCase();
    const queryTab = (searchParams.get('tab') || '').toLowerCase();
    const targetTab = TABS.includes(queryTab) ? queryTab : (TABS.includes(hashTab) ? hashTab : '');
    if (targetTab) state.tab = targetTab;

    initTabPill();
    bindEvents();

    try {
      state.data = await loadMatch();
      state.lastAppliedSeq = ++state.updateSeq;
      state.lastUpdated = new Date();
      state.team = defaultTeam();
      render();
      console.log('Match Center: loaded match data successfully', state.data?.match?.id, state.data?.match?.result);
    } catch (err) {
      // The provider answers 403 (or 404) until a match has a scorecard
      const notStarted = err.status === 403 || err.status === 404;
      console[notStarted ? 'info' : 'error']('Match Center: match feed not loaded', err);
      showMessage(notStarted
        ? 'Match details will appear here once the match starts.'
        : 'Match details are not available right now. Please try again shortly.');
    } finally {
      scheduleRefresh();
    }
  }

  /**
   * List view: load js/matches.js (same cards, tabs and filters as /schedule-fixtures-results)
   */
  function loadListView() {
    const script = document.createElement('script');
    script.src = LIST_SCRIPT;
    document.body.appendChild(script);
  }

  /**
   * Load + merge assets/data/match-center.json over DEFAULT_CONFIG (defaults are used if it fails)
   */
  async function loadConfig() {
    try {
      const json = await fetchJSON(CONFIG_URL);
      return Object.assign({}, DEFAULT_CONFIG, json, {
        primarySource: json.primarySource || DEFAULT_CONFIG.primarySource,
        feeds: Object.assign({}, DEFAULT_CONFIG.feeds, json.feeds || {}),
        teams: Object.assign({}, DEFAULT_CONFIG.teams, json.teams || {}),
        teamAliases: Object.assign({}, DEFAULT_CONFIG.teamAliases, json.teamAliases || {})
      });
    } catch (err) {
      console.warn('Match Center: config not loaded, using defaults', err);
      return DEFAULT_CONFIG;
    }
  }

  /**
   * Data: fetch the match's feeds and return the normalized shape. ?match=sample reads config.sampleFeedUrl.
   * Feeds can be loaded in two priority modes controlled by PRIMARY_DATA_SOURCE (or config.primarySource):
   *   - 'scorecard' (current default):
   *       1. Legacy 6 scorecard feeds (scoreboard.json, fullscorecard.json, commentary_1/2, wagonwheel, MatchInfoPartnership)
   *       2. Fallback: Unified single feed: {competitionId}/{matchId}.json.gz
   *       3. Fallback: Competition fixtures.json
   *   - 'unified' (can be reverted easily in the future):
   *       1. Unified single feed: {competitionId}/{matchId}.json.gz
   *       2. Fallback: Legacy 6 scorecard feeds
   *       3. Fallback: Competition fixtures.json
   */
  async function loadMatch() {
    const feeds = state.config.feeds;
    if (state.matchId.toLowerCase() === SAMPLE_ID) {
      return normalizeMatch(await fetchJSON(state.config.sampleFeedUrl));
    }

    let compId = state.compId;
    if (!compId && state.matchId) {
      try { compId = sessionStorage.getItem('mc_comp_' + state.matchId) || ''; } catch (e) { }
    }
    if (!compId) {
      const mIdNum = Number(state.matchId);
      if (mIdNum >= 55400 && mIdNum <= 55600) compId = '3472'; // Season 5
      else if (mIdNum >= 46200 && mIdNum <= 46300) compId = '3148'; // Season 4
      else if (mIdNum >= 38000 && mIdNum <= 39500) compId = '2761'; // Season 3
      else if (mIdNum >= 20000 && mIdNum <= 25000) compId = '2172'; // Season 2
      else if (mIdNum >= 1000 && mIdNum <= 2000) compId = '1676'; // Season 1
      else if (mIdNum === 56042 || (mIdNum >= 56000 && mIdNum <= 56100)) compId = '3822'; // Rising Stars
      else compId = feeds.competitionId || '3472';
    }
    state.compId = compId;

    const candidateCompIds = [
      compId,
      '3472',
      '3148',
      '2761',
      '3822',
      '2172',
      '1676',
      feeds.competitionId
    ].filter((c, idx, arr) => c && arr.indexOf(c) === idx);

    // Loader 1: Legacy 6 scorecard feeds (scoreboard.json, fullscorecard.json, commentary_1/2, wagonwheel, MatchInfoPartnership)
    async function loadFromScorecardFeeds() {
      if (!feeds.scorecard) return null;
      const scorecardData = await loadScorecardFeeds();
      if (scorecardData && scorecardData.match) {
        return normalizeMatch(scorecardData);
      }
      return null;
    }

    // Loader 2: Unified .json.gz match data API
    async function loadFromUnifiedFeed() {
      const matchDataPattern = feeds.matchData || 'https://d335mv6ndy2xyt.cloudfront.net/c21-match-data/limited/{competitionId}/{matchId}.json.gz';
      let lastFeedErr = null;
      for (const cid of candidateCompIds) {
        const matchDataUrl = matchDataPattern
          .replace('{competitionId}', encodeURIComponent(cid))
          .replace('{matchId}', encodeURIComponent(state.matchId));
        try {
          const data = await fetchGzJSON(matchDataUrl);
          if (data && (data.matchinfo || data.ltinning)) {
            state.compId = cid;
            try { sessionStorage.setItem('mc_comp_' + state.matchId, cid); } catch (e) { }
            return normalizeMatch(await fillMissingBalls(mapUnifiedMatchFeed(data)));
          }
        } catch (err) {
          lastFeedErr = err;
        }
      }
      if (lastFeedErr) throw lastFeedErr;
      return null;
    }

    // Loader 3: Competition fixtures.json summary (for archived seasons or minimal data fallback)
    async function loadFromFixtures() {
      const fixturesBaseUrl = (feeds.baseUrl || 'https://dz8zbd8amw7pd.cloudfront.net/ILT20/feeds/Comp').replace(/\/+$/, '');
      for (const cid of candidateCompIds) {
        try {
          const fixturesUrl = `${fixturesBaseUrl}/${encodeURIComponent(cid)}/fixtures.json`;
          const fixturesData = await fetchJSON(fixturesUrl);
          const matchesList = Array.isArray(fixturesData) ? fixturesData : (fixturesData && fixturesData.Matchsummary ? fixturesData.Matchsummary : []);
          const found = matchesList.find(m => String(m.MatchID || m.MatchId || m.id) === String(state.matchId));
          if (found) {
            state.compId = cid;
            try { sessionStorage.setItem('mc_comp_' + state.matchId, cid); } catch (e) { }
            return normalizeMatch(mapFixtureToMatch(found, cid));
          }
        } catch (fErr) { }
      }
      return null;
    }

    // Check strategy: 'scorecard' (6 JSON feeds primary) vs 'unified' (.json.gz primary)
    // To revert easily in the future: set PRIMARY_DATA_SOURCE = 'unified' at top of file,
    // or set "primarySource": "unified" in /assets/data/match-center.json
    const priority = (state.config.primarySource || feeds.primarySource || PRIMARY_DATA_SOURCE || 'scorecard').toLowerCase();

    let lastErr = null;

    if (priority === 'scorecard') {
      // 1. PRIMARY: 6 scorecard JSON feeds (scoreboard.json, fullscorecard.json, etc.)
      try {
        const data = await loadFromScorecardFeeds();
        if (data) return data;
      } catch (err) {
        lastErr = err;
        console.warn('Match Center: scorecard feeds failed, falling back to unified match data API...', err);
      }

      // 2. FALLBACK: Unified .json.gz API
      try {
        const data = await loadFromUnifiedFeed();
        if (data) return data;
      } catch (err) {
        lastErr = err || lastErr;
        console.warn('Match Center: unified match feed fallback failed, checking competition fixtures...', err);
      }
    } else {
      // 1. PRIMARY: Unified .json.gz API
      try {
        const data = await loadFromUnifiedFeed();
        if (data) return data;
      } catch (err) {
        lastErr = err;
        console.warn('Match Center: unified match feed failed, falling back to scorecard feeds...', err);
      }

      // 2. FALLBACK: 6 scorecard JSON feeds (scoreboard.json, fullscorecard.json, etc.)
      try {
        const data = await loadFromScorecardFeeds();
        if (data) return data;
      } catch (err) {
        lastErr = err || lastErr;
        console.warn('Match Center: scorecard feeds fallback failed, checking competition fixtures...', err);
      }
    }

    // 3. LAST-RESORT FALLBACK: Competition fixtures.json
    try {
      const data = await loadFromFixtures();
      if (data) return data;
    } catch (fErr) {
      // ignore fixture errors
    }

    throw lastErr || new Error(`Match data not available for match ${state.matchId}`);
  }

  /**
   * Adapter: map a fixture summary item (from Comp/{compId}/fixtures.json) to match shape
   * Used as high-reliability fallback when detailed ball-by-ball scorecard is restricted or archived
   */
  function mapFixtureToMatch(f, cid) {
    const teamACode = teamCode(f.TeamANameprefix || f.BattingClubName1stprefix || f.TeamAName);
    const teamBCode = teamCode(f.TeamBNameprefix || f.BowlingClubName1stprefix || f.TeamBName);
    const confA = state.config.teams[teamACode] || {};
    const confB = state.config.teams[teamBCode] || {};

    const status = String(f.Status || 'completed').toLowerCase();
    const result = f.Result || f.MatchState || '';

    const innings = [];
    if (f.Runs1st !== undefined || f.Runs2nd !== undefined) {
      const bat1Code = teamCode(f.BattingClubName1stprefix || f.TeamANameprefix);
      const bowl1Code = bat1Code === teamACode ? teamBCode : teamACode;
      innings.push({
        number: 1,
        battingTeam: bat1Code,
        bowlingTeam: bowl1Code,
        runs: num(f.Runs1st),
        wickets: num(f.Wickets1st),
        overs: String(f.Overs1st || '20'),
        maxOvers: num(f.MaxOvers1st) || 20,
        runRate: f.RunRate1st || '0.00',
        batting: [], bowling: [], fallOfWickets: [], partnerships: [], overByOver: [], balls: [],
        extras: { total: 0, wides: 0, noBalls: 0, legByes: 0, byes: 0, penalty: 0 }
      });
      if (f.Runs2nd !== undefined) {
        innings.push({
          number: 2,
          battingTeam: bowl1Code,
          bowlingTeam: bat1Code,
          runs: num(f.Runs2nd),
          wickets: num(f.Wickets2nd),
          overs: String(f.Overs2nd || '20'),
          maxOvers: num(f.MaxOvers2nd) || 20,
          runRate: f.RunRate2nd || '0.00',
          batting: [], bowling: [], fallOfWickets: [], partnerships: [], overByOver: [], balls: [],
          extras: { total: 0, wides: 0, noBalls: 0, legByes: 0, byes: 0, penalty: 0 }
        });
      }
    }

    const pomName = (f.MOM || '').trim();
    const pomId = String(f.MOM_ID || '');

    return {
      match: {
        id: String(f.MatchID || state.matchId),
        matchNumber: f.MatchNumber || (f.MatchNo ? `Match ${f.MatchNo}` : ''),
        status,
        result: status === 'completed' ? result : '',
        liveText: status === 'live' ? result : '',
        winningTeam: f.IsWon1st === '1' ? teamCode(f.BattingClubName1stprefix) : (f.IsWon2nd === '1' ? teamCode(f.BattingClubName2ndprefix) : ''),
        date: f.Local_Date || f.IST_Date || '',
        time: f.Local_Time ? f.Local_Time.slice(0, 5) : (f.TimeAMPM || ''),
        timezone: state.config.feeds.timezoneLabel || 'GST',
        venue: String(f.Venue || '').replace(/\s*,\s*/g, ', '),
        season: (state.config.seasonNames || {})[String(cid)] || f.CompName || '',
        tournament: f.CompName || 'DP World ILT20',
        toss: f.Toss || '',
        onFieldUmpires: [],
        thirdUmpire: null,
        matchReferee: null,
        playerOfTheMatch: pomName ? {
          playerId: pomId,
          name: pomName,
          team: '',
          text: f.MOM_Text || f.MOM_Wkts || ''
        } : null
      },
      teams: [
        { code: teamACode, name: f.TeamAName || confA.name || teamACode, logo: f.TeamAImage || confA.logo || '', banner: confA.banner || '', color: confA.color || '#38004f', players: [], substitutes: [] },
        { code: teamBCode, name: f.TeamBName || confB.name || teamBCode, logo: f.TeamBImage || confB.logo || '', banner: confB.banner || '', color: confB.color || '#cc1a27', players: [], substitutes: [] }
      ],
      innings,
      current: { batters: [], bowlers: [] }
    };
  }

  /**
   * Adapter: an innings with overs bowled but an empty ltball in the match data API takes its balls (commentary,
   * ball chips, wagon wheel, Manhattan) from the scorecard feeds instead. Our auto commentary is used whenever ltball
   * has balls; before the match neither feed has any, so nothing extra is fetched.
   */
  async function fillMissingBalls(mapped) {
    const missing = mapped.innings.filter(inn => !inn.balls.length && oversToBalls(inn.overs) > 0);
    if (!missing.length || !state.config.feeds.scorecard) return mapped;
    try {
      const legacy = await loadScorecardFeeds();
      missing.forEach(inn => {
        const old = legacy.innings.find(x => x.number === inn.number);
        if (!old || !old.balls.length) return;
        inn.balls = old.balls;
        inn.overByOver = overByOver(old.balls);
        // Partnerships were worked out from the (empty) balls when the API had no ltpartnershipcard
        if (!inn.partnerships.some(x => x.balls)) inn.partnerships = old.partnerships;
      });
    } catch (err) {
      console.warn('Match Center: ball by ball not in the match data API and the scorecard feeds failed', err);
    }
    return mapped;
  }

  /**
   * Data: the six scorecard feeds for the match, mapped (not yet normalized). Used when the match data API fails,
   * and by fillMissingBalls() for innings the API has no balls for.
   */
  async function loadScorecardFeeds() {
    const feeds = state.config.feeds;
    const base = feeds.scorecard.replace('{matchId}', encodeURIComponent(state.matchId));
    const optional = url => fetchJSON(url).catch(() => null);
    if (state.squad === undefined) state.squad = feeds.squad ? optional(feeds.squad) : Promise.resolve(null);
    const [scoreboard, fullscorecard, commentary1, commentary2, wagonwheel, info, squad] = await Promise.all([
      fetchJSON(`${base}scoreboard.json`),
      fetchJSON(`${base}fullscorecard.json`),
      optional(`${base}commentary_1.json`),
      optional(`${base}commentary_2.json`),
      optional(`${base}wagonwheel.json`),
      optional(`${base}MatchInfoPartnership.json`),
      state.squad
    ]);
    return mapScorecardFeeds({
      scoreboard, fullscorecard, commentary: [commentary1, commentary2], wagonwheel, info, squad
    });
  }

  /**
   * Helper: parse an ArrayBuffer that might be gzip-compressed or raw UTF-8 JSON.
   */
  async function parseGzBuffer(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      if (typeof DecompressionStream !== 'undefined') {
        try {
          const ds = new DecompressionStream('gzip');
          const decompressed = new Response(new Response(arrayBuffer).body.pipeThrough(ds));
          const text = await decompressed.text();
          return JSON.parse(text);
        } catch (_) { }
      }
    }
    const text = new TextDecoder('utf-8').decode(arrayBuffer);
    return JSON.parse(text);
  }

  /**
   * Helper: GET a JSON / GZ file.
   * Browsers transparently decompress responses with Content-Encoding: gzip.
   * Prioritizes same-origin proxy when hosted on HTTP/HTTPS to prevent browser CORS blocks,
   * with direct CloudFront fallback and arrayBuffer decompression.
   */
  async function fetchGzJSON(url) {
    const urlsToTry = [];
    if (url.includes('d335mv6ndy2xyt.cloudfront.net/c21-match-data/')) {
      const relativePath = url.replace(/https?:\/\/[^/]+/, '');
      if (typeof window !== 'undefined' && window.location && window.location.protocol.startsWith('http')) {
        urlsToTry.push(relativePath);
      }
      urlsToTry.push(url);
    } else {
      urlsToTry.push(url);
    }

    let lastErr = null;
    const cacheBuster = `_t=${Date.now()}`;
    for (const targetUrl of urlsToTry) {
      try {
        const sep = targetUrl.includes('?') ? '&' : '?';
        const finalUrl = `${targetUrl}${sep}${cacheBuster}`;
        const res = await fetch(finalUrl, { cache: 'no-cache' });
        if (!res.ok) {
          const err = new Error(`${res.status} ${targetUrl}`);
          err.status = res.status;
          throw err;
        }
        const buf = await res.arrayBuffer();
        return await parseGzBuffer(buf);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  }

  /**
   * Helper: GET a JSON file (no-cache). Errors carry `status` so a 403 (no scorecard yet) can be told apart.
   */
  function fetchJSON(url) {
    const sep = url.includes('?') ? '&' : '?';
    const finalUrl = `${url}${sep}_t=${Date.now()}`;
    return fetch(finalUrl, { cache: 'no-cache' }).then(res => {
      if (!res.ok) {
        const err = new Error(`${res.status} ${url}`);
        err.status = res.status;
        throw err;
      }
      return res.json();
    });
  }

  /**
   * Sequential Data Updater: Fetches the latest scorecard & match data in sequence.
   * Protects against race conditions by discarding stale out-of-order responses,
   * avoiding overlapping requests, and preserving user UI interaction state.
   */
  async function updateDataSeq(reason = 'timer') {
    if (state.isUpdating) return;
    state.isUpdating = true;
    const currentSeq = ++state.updateSeq;

    try {
      const freshData = await loadMatch();
      // Discard stale out-of-order responses
      if (currentSeq < state.lastAppliedSeq) {
        return;
      }
      state.lastAppliedSeq = currentSeq;
      state.lastUpdated = new Date();

      const hadData = !!state.data;
      const beforeStatus = state.data?.match?.status;
      state.data = freshData;

      if (!hadData || state.data.match.status !== beforeStatus || !state.team || (state.data.match.status === 'live' && !inningsOf(state.team))) {
        state.team = defaultTeam();
      }

      render();
      console.log(`Match Center [seq ${currentSeq}]: updated successfully (${reason}) at ${new Date().toLocaleTimeString()}`);
    } catch (err) {
      console.warn(`Match Center [seq ${currentSeq}]: update failed (${reason})`, err);
    } finally {
      state.isUpdating = false;
      scheduleRefresh();
    }
  }

  /**
   * Re-fetch live match data on a recurring timer loop interval:
   * 20s when match is live, 60s background standby when upcoming or waiting to start.
   * Stops interval loop only for completed matches or sample matches.
   * Keeps active tab and filters intact across updates.
   */
  function scheduleRefresh() {
    clearTimeout(state.refreshTimer);

    // Stop timer loop for completed matches or sample matches
    const status = String(state.data?.match?.status || '').toLowerCase();
    if (state.data?.sample || status === 'completed') {
      if (status === 'completed') {
        console.log('Match Center: match is completed. Live auto-refresh interval stopped.');
      }
      return;
    }

    const searchParams = typeof window !== 'undefined' && window.location ? new URLSearchParams(window.location.search) : null;
    const customInterval = searchParams ? parseInt(searchParams.get('refresh') || searchParams.get('interval'), 10) : null;

    const isLive = status === 'live';
    const defaultSeconds = isLive
      ? (Number(state.config?.liveRefreshSeconds) || 20)
      : (Number(state.config?.idleRefreshSeconds) || 60);

    const seconds = customInterval && customInterval > 0
      ? customInterval
      : defaultSeconds;

    state.refreshTimer = setTimeout(() => {
      updateDataSeq('interval');
    }, seconds * 1000);
  }

  if (typeof window !== 'undefined') {
    window.refreshMatchCenter = () => updateDataSeq('manual');

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !state.isUpdating) {
        const status = String(state.data?.match?.status || '').toLowerCase();
        if (status === 'completed' || state.data?.sample) return;

        const liveSec = Number(state.config?.liveRefreshSeconds) || 20;
        const idleSec = Number(state.config?.idleRefreshSeconds) || 60;
        const intervalMs = (status === 'live' ? liveSec : idleSec) * 1000;

        const lastTime = state.lastUpdated ? state.lastUpdated.getTime() : 0;
        if (Date.now() - lastTime >= intervalMs) {
          updateDataSeq('visibility');
        }
      }
    });

    window.addEventListener('beforeunload', () => {
      if (state.refreshTimer) clearTimeout(state.refreshTimer);
    });
  }

  /**
   * Show a message in place of the tabs (no data yet, or the feed failed)
   */
  function showMessage(text) {
    els.message.textContent = text;
    els.message.hidden = false;
    els.tabsWrap.hidden = true;
    els.mini.hidden = true;
    els.panel.hidden = true;
  }

  /**
   * Data: fill defaults on the page's own shape (from mapScorecardFeeds() or the sample file).
   * Provider field names are only read in mapScorecardFeeds() and its helpers.
   */
  function normalizeMatch(raw) {
    const match = Object.assign({ status: 'completed' }, raw.match || {});
    match.status = String(match.status || '').toLowerCase();

    const teams = (raw.teams || []).map(t => {
      const code = teamCode(t.code || t.name);
      const conf = state.config.teams[code] || {};
      return Object.assign({}, t, {
        code,
        name: t.name || conf.name || code,
        logo: t.logo || conf.logo || '',
        banner: t.banner || conf.banner || '',
        color: t.color || conf.color || '#38004f',
        players: t.players || [],
        substitutes: t.substitutes || []
      });
    });

    const players = new Map();
    teams.forEach(t => t.players.concat(t.substitutes).forEach(p => players.set(String(p.id), Object.assign({ team: t.code }, p))));

    const innings = (raw.innings || []).map(inn => Object.assign({}, inn, {
      battingTeam: teamCode(inn.battingTeam),
      bowlingTeam: teamCode(inn.bowlingTeam),
      batting: inn.batting || [],
      didNotBat: inn.didNotBat || [],
      bowling: inn.bowling || [],
      fallOfWickets: inn.fallOfWickets || [],
      partnerships: inn.partnerships || [],
      overByOver: inn.overByOver || [],
      balls: inn.balls || [],
      extras: Object.assign({ total: 0, wides: 0, noBalls: 0, legByes: 0, byes: 0, penalty: 0 }, inn.extras || {})
    }));

    return { match, teams, innings, players, sample: raw.sample === true, current: raw.current || { batters: [], bowlers: [] } };
  }

  // Auto commentary for the unified feed (ltball has no text): wording tables, then autoCommentary() and its helpers.
  // Every table is keyed by the feed's value in lower case; a value not listed is simply left out of the sentence.
  const COMM_LENGTHS = {
    'full/half volley': 'full',
    'length': 'on a good length',
    'back of length': 'back of a length',
    'back of length/short': 'short of a length',
    'short': 'short',
    'yorker': 'a yorker',
    'full toss': 'a full toss'
  };

  const COMM_LINES = {
    'outside off': 'outside off',
    'wicket to wicket': 'on the stumps',
    'wide outside off': 'wide outside off',
    'outside leg': 'down the leg side',
    'wide outside leg': 'well down the leg side'
  };

  // Deliveries worth naming. Stock balls (Straight, Off Break, Leg Break, Orthodox, Chinaman, Back of Hand) are not named.
  const COMM_VARIATIONS = {
    'googly': 'googly',
    'carrom': 'carrom ball',
    'knuckle': 'knuckle ball',
    'slider': 'slider',
    'arm ball': 'arm ball',
    'off cutter': 'off-cutter',
    'leg cut': 'leg-cutter',
    'bouncer': 'bouncer',
    'slow bouncer': 'slower bouncer',
    'quicker ball': 'quicker one',
    'wide yorker': 'wide yorker',
    'beamer': 'beamer',
    'yorker': 'yorker',
    'full toss': 'full toss'
  };

  const COMM_MOVEMENT = {
    'inswing': 'swinging in',
    'out swing': 'swinging away',
    'reverse swing in': 'reversing in',
    'reverse swing out': 'reversing away',
    'seamed in': 'seaming in',
    'seamed out': 'seaming away',
    'angled in': 'angled in',
    'angled away': 'angled across'
  };

  // Stroke -> [base verb, present tense]: "looks to pull" / "pulls"
  const COMM_STROKES = {
    'pull shot': ['pull', 'pulls'],
    'cover drive': ['drive', 'drives'],
    'off drive': ['drive', 'drives'],
    'on drive': ['drive', 'drives'],
    'straight drive': ['drive', 'drives'],
    'square drive': ['drive', 'drives'],
    'square cut': ['cut', 'cuts'],
    'uppercut': ['upper-cut', 'upper-cuts'],
    'worked': ['work it', 'works it'],
    'push': ['push', 'pushes'],
    'flick': ['flick', 'flicks'],
    'leg glance': ['glance', 'glances'],
    'steer': ['steer', 'steers'],
    'slog': ['slog', 'slogs'],
    'sweep shot': ['sweep', 'sweeps'],
    'slog sweep': ['slog-sweep', 'slog-sweeps'],
    'reverse sweep': ['reverse-sweep', 'reverse-sweeps'],
    'paddle scoop': ['scoop', 'scoops'],
    'inside out': ['go inside-out', 'goes inside-out'],
    'pickup': ['pick it up', 'picks it up'],
    'frontfoot defensive': ['defend', 'defends on the front foot'],
    'backfoot defensive': ['defend', 'defends off the back foot']
  };

  const COMM_EDGES = {
    'outside edge': 'takes the outside edge',
    'inside edge': 'gets an inside edge',
    'bottom edge': 'gets a bottom edge',
    'top edge': 'gets a top edge',
    'shoulder of bat': 'gets it off the shoulder of the bat',
    'glove': 'gets a glove on it'
  };

  const COMM_FOOTWORK = {
    'charging': ['dances down the track and ', 'steps out and ', 'comes down the track and '],
    'creating room': ['makes room and '],
    'outsideoff': ['shuffles across and ']
  };

  // Wagon wheel areas that read better with a hyphen or as one word
  const COMM_AREAS = {
    'long on': 'long-on',
    'long off': 'long-off',
    'mid on': 'mid-on',
    'mid off': 'mid-off',
    'mid wicket': 'midwicket',
    'deep mid wicket': 'deep midwicket',
    'deep mid off': 'deep mid-off',
    'short thirdman': 'short third man'
  };

  const COMM_WORDS = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

  /**
   * Adapter: running state for one innings' auto commentary (free hit, the over's runs, bowler wickets,
   * balls faced). fielders: the fielding side's players (finds the keeper and full names for "c KOHLER").
   */
  function commentaryContext(card, fielders) {
    return {
      card,
      fielders: fielders || [],
      keeper: (fielders || []).find(p => p.isKeeper) || null,
      freeHit: false,
      over: null,
      overRuns: 0,
      overLegal: 0,
      faced: {},
      bowlerWickets: {},
      lastWicketBowler: '',
      wicketsInRow: 0
    };
  }

  /**
   * Adapter: one ltball row -> one commentary sentence, e.g.
   * "Noor Ahmad to David Willey, FOUR, short and wide outside off, cuts hard through point."
   * Call in ball order: ctx carries the free hit, maiden, milestone and wicket-streak state.
   */
  function autoCommentary(b, ctx) {
    if (b.Comment && typeof b.Comment === 'string' && b.Comment.trim()) return tidyCommentary(b.Comment.trim());

    const seed = num(b.InningsID) * 1000 + num(b.BallID);
    const kind = ballExtrasType(b);
    const extraRuns = num(b.Extras);
    const batRuns = num(b.BatRuns);
    const striker = b.StrikerName || 'the batter';
    const bowler = b.bowlerName || 'The bowler';
    const legal = kind !== 'wide' && kind !== 'noball';

    // Over bookkeeping (maiden at the end of the over)
    if (ctx.over !== b.overid) {
      ctx.over = b.overid;
      ctx.overRuns = 0;
      ctx.overLegal = 0;
    }
    ctx.overRuns += num(b.BowlRuns);
    if (legal) ctx.overLegal++;
    const faced = (ctx.faced[b.StrikerID] || 0) + num(b.BatBalls);
    ctx.faced[b.StrikerID] = faced;

    const freeHit = ctx.freeHit;
    ctx.freeHit = kind === 'noball' || (freeHit && kind === 'wide');

    const delivery = commDelivery(b, seed);
    const parts = [];
    const after = [];

    if (num(b.IsWicket)) {
      parts.push('OUT', delivery, commWicket(b, ctx, seed));
    } else if (kind === 'wide') {
      parts.push(extraRuns > 1 ? `${extraRuns} wides` : 'wide', delivery);
      if (extraRuns === 5) parts.push('and it runs away to the boundary');
    } else if (kind === 'legbye' || kind === 'bye') {
      const label = kind === 'legbye' ? 'leg bye' : 'bye';
      parts.push(`${extraRuns} ${label}${extraRuns === 1 ? '' : 's'}`, delivery);
      const stroke = COMM_STROKES[lower(b.Stroke)];
      const attempt = stroke && lower(b.BatSubjectName) !== 'left alone' ? `looks to ${stroke[0]}, ` : '';
      parts.push(kind === 'legbye'
        ? `${attempt}misses and it comes off the pad${commArea(b, extraRuns, ' to ')}`
        : `${attempt}misses and it goes past the keeper${commArea(b, extraRuns, ' to ')}`);
    } else if (kind === 'penalty') {
      parts.push(`${extraRuns} penalty runs`);
    } else {
      const tag = commRunsTag(batRuns);
      parts.push(kind === 'noball' ? `no ball, ${tag}` : tag, delivery, commShot(b, batRuns, seed));
    }

    // Fielding, reviews, milestones
    if (!num(b.IsWicket)) {
      const drop = commDroppedCatch(b);
      if (drop) after.push(drop);
      else if (num(b.saverun) > 0) {
        const who = b.SR_Fielder_Name ? ` by ${b.SR_Fielder_Name}` : '';
        after.push(`${lower(b.FieldingActions) === 'dive' ? 'Superb diving stop' : 'Good work in the field'}${who} saves ${commRunsWord(num(b.saverun))}.`);
      }
      if (!drop && num(b.MisRun) < 0) {
        const who = b.MR_FielderName ? ` by ${b.MR_FielderName}` : '';
        after.push(`A misfield${who} costs ${commRunsWord(-num(b.MisRun))}.`);
      }
      if (b.Directhit_name === 'ON-Target') after.push('Direct hit, but the batters make it home.');
      else if (b.Directhit_name === 'OFF-Target') after.push('The throw misses the stumps.');
      if (num(b.OverThrowRuns) > 0) after.push(`${commRunsWord(num(b.OverThrowRuns))} from overthrows.`);
      if (num(b.isDRS)) after.push('The decision is reviewed, and it stays not out.');
      else if (lower(b.Appeal) === 'appeal') after.push('Appeal, not given.');
    } else if (num(b.isDRS)) {
      after.push('Out after a review.');
    }

    const score = num(b.BatsmenScore);
    const before = score - batRuns;
    [100, 50].some(m => {
      if (score >= m && before < m && batRuns > 0) {
        after.push(`${m === 100 ? 'Hundred' : 'Fifty'} for ${striker}, off ${faced} balls.`);
        return true;
      }
      return false;
    });

    if (legal && num(b.endover) && ctx.overLegal >= 6 && ctx.overRuns === 0) after.push(`A maiden over from ${bowler}.`);

    const text = parts.filter(Boolean).join(', ');
    return `${bowler} to ${striker}${freeHit ? ' (free hit)' : ''}, ${text}.${after.length ? ' ' + after.join(' ') : ''}${kind === 'noball' ? ' Free hit coming up.' : ''}`;
  }

  /**
   * Helper: extras type of an ltball row (wide, noball, legbye, bye, penalty) or '' for a ball off the bat.
   * The feed marks no-balls as ExtrasTypeName "other" / ExtrasGroup "N" (extrastype 5).
   */
  function ballExtrasType(b) {
    const group = lower(b.ExtrasGroup);
    const name = lower(b.ExtrasTypeName);
    if (group === 'w' || name === 'wide') return 'wide';
    if (group === 'n' || group === 'nb' || name === 'noball' || name === 'no ball') return 'noball';
    if (group === 'lb' || name.includes('legbye') || num(b.legBye) > 0) return 'legbye';
    if (group === 'b' || name === 'bye' || name === 'byes' || num(b.bye) > 0) return 'bye';
    if (group === 'p' || name.includes('penal')) return 'penalty';
    // "other" with no legal ball bowled is a no-ball
    if (name === 'other' && num(b.Extras) > 0) return num(b.BowlBalls) ? 'penalty' : 'noball';
    return '';
  }

  /**
   * Helper: "a googly, full and outside off, swinging away" (variation, length + line, movement; quick pace balls get the speed)
   */
  function commDelivery(b, seed) {
    const style = lower(b.DeliveryStyle);
    const variation = COMM_VARIATIONS[style] || '';
    let length = COMM_LENGTHS[lower(b.AdvLength)] || '';
    let line = COMM_LINES[lower(b.AdvLine)] || '';
    // "a wide yorker outside off", not "a wide yorker wide outside off"
    if (variation.startsWith('wide ') && line.startsWith('wide ')) line = line.slice(5);
    let spot;
    if (!variation) {
      const joiner = length === 'full' || length === 'short' ? ' and ' : ' ';
      spot = length && line ? `${length}${joiner}${line}` : (length || line);
    } else {
      // A named ball plus a length that is itself a ball ("a yorker", "a full toss"): drop it when it repeats the
      // variation ("a wide yorker", "a beamer"), else read it as a length ("a slider at yorker length on the stumps")
      if (length.startsWith('a ')) {
        const noun = length.slice(2);
        length = variation.includes(noun) || variation === 'beamer' ? '' : (noun === 'yorker' ? 'at yorker length' : 'on the full');
      }
      const named = `${article(variation)} ${variation}`;
      if (!length || length.startsWith('at ') || length.startsWith('on the full')) spot = [named, length, line].filter(Boolean).join(' ');
      else spot = `${named}, ${length}${length === 'full' || length === 'short' ? ' and ' : ' '}${line}`.trim();
    }

    const extras = [];
    if (COMM_MOVEMENT[style]) extras.push(COMM_MOVEMENT[style]);
    const speed = parseFloat(b.bowlSpeed);
    if (lower(b.PaceorSpin_name) === 'pace' && speed >= 140) extras.push(`${speed.toFixed(1)} km/h`);
    if (num(b.OverorRound) === 2 && seed % 4 === 0) extras.push('from round the wicket');
    return [spot, ...extras].filter(Boolean).join(', ');
  }

  /**
   * Helper: the batter's stroke for a ball off the bat: "dances down the track and slogs over long-on, 88 metres"
   */
  function commShot(b, runs, seed) {
    const subject = lower(b.BatSubjectName);
    const stroke = COMM_STROKES[lower(b.Stroke)];
    const connection = lower(b.ShotConnectionName);

    if (subject === 'left alone') return pick(['left alone', 'shoulders arms', 'lets it go'], seed);
    if (!stroke) {
      if (lower(b.Creasemovement) === 'ducked') return 'ducks underneath it';
      if (connection === 'hit pad') return 'struck on the pad';
      if (connection === 'hit body') return 'hits the body';
      return runs ? `${commRunsWord(runs)}${commArea(b, runs, ' to ')}` : '';
    }
    if (subject === 'beaten') {
      return connection === 'hit pad' ? `looks to ${stroke[0]}, misses and is hit on the pad` : `looks to ${stroke[0]} and is beaten`;
    }

    const footwork = COMM_FOOTWORK[lower(b.Creasemovement)];
    const lead = footwork ? pick(footwork, seed) : '';
    const via = runs === 6 ? ' over ' : (runs === 4 ? ' through ' : ' to ');
    const area = commArea(b, runs, via);
    let shot;
    if (COMM_EDGES[connection]) shot = `${lead}looks to ${stroke[0]}, ${COMM_EDGES[connection]}${area}`;
    else if (connection === 'hit pad') shot = `${lead}looks to ${stroke[0]}, off the pad${area}`;
    else {
      const hard = runs === 4 && connection === 'good contact' ? pick([' hard', ' crisply', ''], seed) : '';
      shot = `${lead}${stroke[1]}${hard}${area}`;
    }
    if (runs === 6 && num(b.SixDistance) > 0) shot += `, ${Math.round(num(b.SixDistance))} metres`;
    else if (runs < 4 && num(b.InTheair) && !lower(b.CatchTaken_Dropped).startsWith('catch dropped')) shot += ', in the air but safe';
    return shot;
  }

  /**
   * Helper: where the ball went: " to deep midwicket", " over long-on", " into the off side" (the inner ring has no name)
   */
  function commArea(b, runs, via) {
    const raw = lower(b.AdvWagonWheel);
    if (!raw) return '';
    if (raw === 'inner circle') return runs >= 4 ? '' : (lower(b.OnorOff).startsWith('off') ? ' into the off side' : ' into the leg side');
    const area = COMM_AREAS[raw] || raw;
    if (via === ' through ' && /^(deep |long|third man|fine leg)/.test(area)) return ` to the ${area} boundary`;
    return `${via}${area}`;
  }

  /**
   * Helper: how the batter got out, with the scorecard line: "picks out Vriitya Aravind at deep point. Sediqullah Atal c Aravind b Shah 16 (13)."
   */
  function commWicket(b, ctx, seed) {
    const how = lower(b.dismissaltype);
    const stroke = COMM_STROKES[lower(b.Stroke)];
    const connection = lower(b.ShotConnectionName);
    const footwork = COMM_FOOTWORK[lower(b.Creasemovement)];
    const lead = footwork ? pick(footwork, seed) : '';
    const outId = String(b.Dismissedplayer || b.StrikerID || '');
    const row = (ctx.card.ltbattingcard || []).find(r => String(r.ID || r.CricketPlayerId) === outId);
    const dismissal = row ? String(row.Dismissal || '') : '';
    const fielder = dismissalFielder(dismissal, ctx.fielders) || b.Wto_Fielder_name || '';
    const keeper = (ctx.keeper && ctx.keeper.name) || fielder || 'the keeper';
    const bowler = b.bowlerName || 'the bowler';
    let text;

    if (how === 'bowled') {
      if (stroke && (connection === 'bottom edge' || connection === 'inside edge')) text = `${lead}looks to ${stroke[0]} and drags it onto the stumps`;
      else if (stroke) text = `${lead}looks to ${stroke[0]}, misses, and ${pick(['the stumps are rattled', 'the bails go flying', 'it crashes into the stumps'], seed)}`;
      else text = 'beats the bat and hits the stumps';
    } else if (how === 'caught') {
      const pos = lower(b.fieldPosition);
      const attempt = stroke ? (COMM_EDGES[connection] ? `${lead}looks to ${stroke[0]}, ${COMM_EDGES[connection]}` : `${lead}${stroke[1]}`) : 'gets a touch';
      if (pos === 'wicket keeper') text = `${attempt}, and ${keeper} takes the catch behind the stumps`;
      else if (pos === 'on the wicket' || (fielder && fielder === bowler)) text = `${attempt}, and ${bowler} takes the return catch`;
      else {
        const place = pos === 'straight hit' ? ' down the ground' : (pos ? ` at ${COMM_AREAS[pos] || pos}` : '');
        text = `${attempt}, ${pick(['picks out', 'finds'], seed)} ${fielder || 'the fielder'}${place}`;
      }
      const ease = lower(b.CatchType_Name);
      if (ease === 'difficult') text += ', brilliantly taken';
      else if (ease === 'easy' && seed % 2 && !/behind the stumps|return catch/.test(text)) text += ', who makes no mistake';
    } else if (how === 'lbw') {
      text = stroke ? `${lead}looks to ${stroke[0]}, misses and is trapped in front` : 'trapped in front';
    } else if (how.startsWith('stump')) {
      text = `${lead}${stroke ? `looks to ${stroke[0]}, ` : ''}misses, and ${keeper} whips the bails off`;
    } else if (how.includes('run')) {
      const who = row ? row.player : (b.Dismissedplayer_name || b.StrikerName);
      text = `${who} is run out${b.Directhit_name === 'ON-Target' ? ' by a direct hit' : ''}`;
    } else {
      text = titleCase(b.dismissaltype || 'out');
    }

    // Scorecard line, then the bowler's tally and wickets in a row
    const notes = [];
    if (row) notes.push(`${row.player} ${tidyDismissal(dismissal)} ${num(row.Runs)} (${num(row.Balls)})`);
    const credited = !/run\s*out|retired|obstruct|timed/i.test(how);
    if (credited) {
      const id = String(b.bowlerid);
      const n = (ctx.bowlerWickets[id] || 0) + 1;
      ctx.bowlerWickets[id] = n;
      ctx.wicketsInRow = ctx.lastWicketBowler === id && ctx.lastWicketBall === num(b.BallID) - 1 ? ctx.wicketsInRow + 1 : 1;
      ctx.lastWicketBowler = id;
      ctx.lastWicketBall = num(b.BallID);
      if (ctx.wicketsInRow === 3) notes.push(`Hat-trick for ${bowler}!`);
      else if (ctx.wicketsInRow === 2) notes.push(`Two in two for ${bowler}.`);
      if (n === 5) notes.push(`Five wickets for ${bowler}!`);
      else if (n >= 3 && COMM_WORDS[n]) notes.push(`That is the ${COMM_WORDS[n]} wicket for ${bowler}.`);
    }
    return notes.length ? `${text}. ${notes.join('. ').replace(/!\./g, '!')}`.replace(/\.$/, '') : text;
  }

  /**
   * Helper: dropped catch sentence, or '' ("Dropped! Sam Curran at deep mid-off cannot hold on.")
   */
  function commDroppedCatch(b) {
    const drop = lower(b.CatchTaken_Dropped);
    if (!drop.startsWith('catch dropped')) return '';
    const who = b.Wto_Fielder_name || 'the fielder';
    const pos = lower(b.fieldPosition);
    if (who === b.bowlerName || pos === 'on the wicket') return `Dropped! ${who} cannot hold on to the return catch.`;
    const place = pos === 'wicket keeper' ? ' behind the stumps' : (pos === 'straight hit' ? ' down the ground' : (pos ? ` at ${COMM_AREAS[pos] || pos}` : ''));
    if (drop.endsWith('easy')) return `Dropped! ${who}${place} puts down a simple chance.`;
    if (drop.endsWith('difficult')) return `Dropped! ${who}${place} cannot hold on to a tough chance.`;
    return `Dropped! ${who}${place} cannot hold on.`;
  }

  /**
   * Helper: fielder's full name from a scorecard dismissal ("c KOHLER b RASHID", "st PEPPER b CHAWLA",
   * "run out (HALES)"), matched on surname against the fielding side
   */
  function dismissalFielder(dismissal, fielders) {
    const m = String(dismissal || '').match(/^(?:c|st)\s+(?!&)(.+?)\s+b\s+/i) || String(dismissal || '').match(/run out\s*\(([^)/]+)/i);
    if (!m) return '';
    const surname = m[1].trim().toLowerCase();
    const found = (fielders || []).find(p => p.name.toLowerCase().split(/\s+/).some(w => w.replace(/^-/, '') === surname) ||
      p.name.toLowerCase().endsWith(` ${surname}`));
    return found ? found.name : titleCase(surname);
  }

  /**
   * Helper: scorecard dismissal in title case: "c KOHLER b RASHID" -> "c Kohler b Rashid"
   */
  function tidyDismissal(text) {
    return String(text || '').replace(/[A-Z][A-Z'\-]+/g, w => w.charAt(0) + w.slice(1).toLowerCase());
  }

  /**
   * Helper: result word for a ball off the bat: no run, 1 run, 2 runs, FOUR, SIX
   */
  function commRunsTag(runs) {
    if (runs === 4) return 'FOUR';
    if (runs === 6) return 'SIX';
    return runs ? commRunsWord(runs) : 'no run';
  }

  /**
   * Helper: "1 run" / "3 runs"
   */
  function commRunsWord(n) {
    return `${n} run${n === 1 ? '' : 's'}`;
  }

  /**
   * Helper: "a" or "an" for the next word
   */
  function article(word) {
    return /^[aeiou]/i.test(word) ? 'an' : 'a';
  }

  /**
   * Helper: one of the options, picked by the ball (the same ball always reads the same across live refreshes)
   */
  function pick(options, seed) {
    return options[Math.abs(seed) % options.length];
  }

  /**
   * Helper: trimmed lower-case string ('' for null)
   */
  function lower(v) {
    return String(v === null || v === undefined ? '' : v).trim().toLowerCase();
  }

  /**
   * Adapter: unified match feed (https://d335mv6ndy2xyt.cloudfront.net/c21-match-data/limited/{compId}/{matchId}.json.gz)
   * -> the shape normalizeMatch() reads.
   * Extracts matchinfo, currentscore, ltinning, and ball-by-ball commentary/wagon wheel from ltball.
   */
  function mapUnifiedMatchFeed(data) {
    const mi = data.matchinfo || {};
    const cs = data.currentscore || {};
    const csd = cs.currentscoresdetail || {};
    const rawInnings = (data.ltinning && data.ltinning.ltinn) || [];
    const cardInnings = rawInnings.slice().sort((a, b) => num(a.inningsno) - num(b.inningsno));

    const homeCode = mi.HomePrefix || teamCode(mi.Home);
    const awayCode = mi.AwayPrefix || teamCode(mi.Away);
    const homeId = String(mi.HomeTeamId || '');
    const awayId = String(mi.AwayTeamId || '');

    // Gather player metadata from innings cards and ltball
    const playerHands = new Map();
    const playerStyles = new Map();
    const playerRoles = new Map();
    const playerImages = new Map();
    const playerFullNames = new Map();

    cardInnings.forEach(inn => {
      (inn.ltbattingcard || []).forEach(b => {
        const id = String(b.ID || b.CricketPlayerId || b.id || '');
        if (!id) return;
        if (b.BatType) playerHands.set(id, String(b.BatType).toUpperCase());
        if (b.PlayingRole) playerRoles.set(id, b.PlayingRole);
        if (b.PlayerImage) playerImages.set(id, b.PlayerImage);
        if (b.player) playerFullNames.set(id, b.player);
      });
      (inn.ltbowlingcard || []).forEach(bw => {
        const id = String(bw.ID || bw.CricketPlayerId || bw.id || '');
        if (!id) return;
        if (bw.BowlType || bw.BowlingType) playerStyles.set(id, bw.BowlType || bw.BowlingType);
        if (bw.PlayingRole && !playerRoles.has(id)) playerRoles.set(id, bw.PlayingRole);
        if (bw.PlayerImage && !playerImages.has(id)) playerImages.set(id, bw.PlayerImage);
        if (bw.Player && !playerFullNames.has(id)) playerFullNames.set(id, bw.Player);
      });
      (inn.ltball || []).forEach(ball => {
        const sId = String(ball.StrikerID || '');
        if (sId) {
          if (!playerHands.has(sId) && ball.BattingType) playerHands.set(sId, String(ball.BattingType).toUpperCase());
          if (!playerFullNames.has(sId) && ball.StrikerName) playerFullNames.set(sId, ball.StrikerName);
        }
        const bId = String(ball.bowlerid || '');
        if (bId) {
          if (!playerStyles.has(bId) && ball.BowlingType) playerStyles.set(bId, ball.BowlingType);
          if (!playerFullNames.has(bId) && ball.bowlerName) playerFullNames.set(bId, ball.bowlerName);
        }
      });
    });

    const playingXI = Array.isArray(mi.playingxi) ? mi.playingxi : [];
    const mapPlayerObj = p => {
      const id = String(p.Strikerid || p.PlayerID || p.id || '');
      const name = p.Player || p.FullName || p.Name || playerFullNames.get(id) || 'Player';
      const isWk = String(p.isWK || p.isWk) === '1' || p.isWK === true;
      const isCapt = String(p.isCaptain) === '1' || p.isCaptain === true;
      const rawRole = playerRoles.get(id) || '';
      let role = 'batter';
      if (isWk) role = 'wicketkeeper';
      else if (/allround/i.test(rawRole)) role = 'allrounder';
      else if (/bowl/i.test(rawRole) || playerStyles.has(id)) role = 'bowler';
      else if (/bat/i.test(rawRole)) role = 'batter';

      const img = playerImages.get(id) ||
        (state.config.feeds.playerImage ? state.config.feeds.playerImage.replace('{playerId}', encodeURIComponent(id)) : '');

      return {
        id,
        name,
        role,
        battingHand: playerHands.get(id) || 'RHB',
        bowlingStyle: playerStyles.get(id) || '',
        bowlingCode: playerStyles.get(id) || '',
        country: p.Country || '',
        image: img,
        isCaptain: isCapt,
        isKeeper: isWk,
        tag: null
      };
    };

    const xiHome = [];
    const xiAway = [];
    playingXI.forEach(p => {
      const cid = String(p.ClubID || '');
      if (cid && cid === homeId) {
        xiHome.push(mapPlayerObj(p));
      } else if (cid && cid === awayId) {
        xiAway.push(mapPlayerObj(p));
      } else {
        const id = String(p.Strikerid || p.PlayerID || p.id || '');
        const playedForInn1 = cardInnings[0] && (
          (cardInnings[0].ltbattingcard || []).some(b => String(b.ID || b.CricketPlayerId || b.id) === id) ||
          (cardInnings[0].ltbowlingcard || []).some(b => String(b.ID || b.CricketPlayerId || b.id) === id)
        );
        if (playedForInn1) {
          const inn1IsHome = cardInnings[0].BattingTeamid === homeId || cardInnings[0].BowlingTeamid === homeId;
          if (inn1IsHome) xiHome.push(mapPlayerObj(p));
          else xiAway.push(mapPlayerObj(p));
        } else {
          xiHome.push(mapPlayerObj(p));
        }
      }
    });

    const teams = [
      { code: homeCode, name: mi.Home || homeCode, players: xiHome, substitutes: [] },
      { code: awayCode, name: mi.Away || awayCode, players: xiAway, substitutes: [] }
    ];

    const allPlayers = xiHome.concat(xiAway);
    const playerById = id => allPlayers.find(p => p.id === String(id)) || null;
    const nameOf = (id, fallback) => {
      const p = playerById(id);
      return p ? p.name : (fallback || 'Player');
    };

    const innings = cardInnings.map(card => {
      const n = num(card.inningsno);
      const batTeamCode = teamCode(card.batteamprefix || card.batteam);
      const bowlTeamCode = teamCode(card.bowlteamprefix || card.bowlteam);

      const batting = (card.ltbattingcard || []).map(b => {
        const id = String(b.ID || b.CricketPlayerId || b.id || '');
        const p = playerById(id) || {};
        const dismissal = String(b.Dismissal || b.dismissal || '').trim();
        const notOut = !dismissal || /not out/i.test(dismissal);
        return {
          playerId: id,
          name: b.player || b.DisplayName || p.name || 'Batter',
          battingHand: String(b.BatType || p.battingHand || 'RHB').toUpperCase(),
          isCaptain: !!(p.isCaptain || String(b.isCaptain) === '1' || b.isCaptain === true),
          isKeeper: !!(p.isKeeper || String(b.isWK || b.isWk) === '1' || b.isWK === true),
          dismissal: notOut ? 'not out' : dismissal,
          isOut: !notOut && !/retired hurt/i.test(dismissal),
          runs: num(b.Runs || b.runs),
          balls: num(b.Balls || b.balls),
          dots: num(b['0s'] || b._0s),
          fours: num(b['4s'] || b._4s),
          sixes: num(b['6s'] || b._6s),
          strikeRate: String(b.SR || b.sr || '0.00')
        };
      });

      const didNotBat = (card.ltdidnotbat || []).map(p => {
        const id = String(p.ID || p.CricketPlayerId || p.PlayerID || p.id || '');
        return { playerId: id, name: p.player || p.PlayerName || p.Player || nameOf(id) };
      });

      const bowling = (card.ltbowlingcard || []).map(bw => {
        const id = String(bw.ID || bw.CricketPlayerId || bw.id || '');
        const p = playerById(id) || {};
        return {
          playerId: id,
          name: bw.Player || bw.player || bw.DisplayName || p.name || 'Bowler',
          bowlingCode: bw.BowlType || bw.BowlingType || p.bowlingStyle || '',
          overs: String(bw.Overs !== undefined ? bw.Overs : (bw.overs || '0')),
          maidens: num(bw.Maiden !== undefined ? bw.Maiden : bw.maiden),
          runs: num(bw.Runs !== undefined ? bw.Runs : bw.runs),
          wickets: num(bw.Wickets !== undefined ? bw.Wickets : bw.wickets),
          economy: String(bw.Econ || bw.econ || '0.00'),
          dots: num(bw.DotBall !== undefined ? bw.DotBall : bw.dotball),
          fours: num(bw.Boundary !== undefined ? bw.Boundary : bw.boundary),
          sixes: num(bw.Six !== undefined ? bw.Six : bw.six),
          wides: num(bw.WD !== undefined ? bw.WD : bw.wd),
          noBalls: num(bw.NB !== undefined ? bw.NB : bw.nb)
        };
      });

      const fallOfWickets = (card.ltfallofwickets || []).map((fow, idx) => {
        const id = String(fow.PlayerID || fow.ID || '');
        return {
          wicket: num(fow.nbr || fow.RowNo || idx + 1),
          score: num(fow.TeamScore !== undefined ? fow.TeamScore : (fow.Runs || 0)),
          playerId: id,
          playerName: fow.PlayerName || fow.PlayerShortName || fow.DisplayName || nameOf(id),
          over: String(fow.Overs || fow.overs || '')
        };
      });

      const partnerships = (card.ltpartnershipcard || []).map((p, idx) => {
        const r1 = num(p.Runs1 !== undefined ? p.Runs1 : p.Runs1_);
        const r2 = num(p.Runs2 !== undefined ? p.Runs2 : p.Runs2_);
        const tot = num(p.TotalRuns);
        const p1Id = String(p.Player1ID || '');
        const p2Id = String(p.Player2ID || '');
        return {
          wicket: parseInt(p.Wkt2 || p.Wkt2_ || idx + 1, 10) || (idx + 1),
          runs: tot,
          balls: num(p.TotalBalls),
          extras: Math.max(0, tot - r1 - r2),
          batter1: { playerId: p1Id, name: p.Player1FullName || p.DisplayNameP1 || p.Player1Name || nameOf(p1Id), runs: r1, balls: num(p.ball1 || p.ball1_) },
          batter2: { playerId: p2Id, name: p.Player2FullName || p.DisplayNameP2 || p.Player2Name || nameOf(p2Id), runs: r2, balls: num(p.ball2 || p.ball2_) }
        };
      });

      const e = (card.ltextras && card.ltextras[0]) || {};
      const extras = {
        total: num(e.Total !== undefined ? e.Total : e.total),
        wides: num(e.Wide !== undefined ? e.Wide : e.wide),
        noBalls: num(e.Noball !== undefined ? e.Noball : e.noball),
        legByes: num(e.legbyes !== undefined ? e.legbyes : (e.legByes || e.legbye)),
        byes: num(e.Byes !== undefined ? e.Byes : e.byes),
        penalty: num(e.penality !== undefined ? e.penality : e.penalty)
      };

      const fielders = (teams.find(t => teamCode(t.code) === bowlTeamCode) || {}).players || [];
      const commentaryCtx = commentaryContext(card, fielders);
      const rawBalls = (card.ltball || []).slice();
      // Ensure balls are ordered sequentially by over and ball sequence
      rawBalls.sort((a, b) => {
        const overA = num(a.overid !== undefined ? a.overid : a.overs);
        const overB = num(b.overid !== undefined ? b.overid : b.overs);
        if (overA !== overB) return overA - overB;
        const bNoA = num(a.BallNo || a.SequenceNo || a.ball);
        const bNoB = num(b.BallNo || b.SequenceNo || b.ball);
        return bNoA - bNoB;
      });
      const balls = rawBalls.map(b => {
        const label = String(b.overs || `${b.overid - 1}.${b.BallNo}`);
        const parts = label.split('.');
        const over = parseInt(parts[0], 10) || 0;
        const ballNum = parseInt(parts[1], 10) || num(b.BallNo) || 1;

        // No-balls come as ExtrasTypeName "other" / ExtrasGroup "N" (see ballExtrasType())
        const exType = ballExtrasType(b);
        const exVal = num(b.Extras);
        const ballExtras = exType ? { type: exType, runs: exVal || (exType === 'penalty' ? 5 : 1) } : null;

        const runs = b.BatRuns !== undefined ? num(b.BatRuns) : (ballExtras && ballExtras.type === 'wide' ? 0 : num(b.Runs));

        let wicket = null;
        if (b.IsWicket) {
          const outId = String(b.Dismissedplayer || b.StrikerID || '');
          const row = batting.find(bt => bt.playerId === outId);
          wicket = {
            kind: String(b.dismissaltype || 'wicket').toLowerCase(),
            playerOutId: outId,
            bowlerCredited: !/run\s*out|retired|obstruct|timed/i.test(b.dismissaltype || ''),
            fielder: dismissalFielder(row && row.dismissal, fielders) || b.Wto_Fielder_name || null,
            dismissal: (row && row.dismissal) || b.dismissaltype || ''
          };
        }

        const shot = !(ballExtras && ballExtras.type === 'wide') ? wagonShot(b, runs) : null;
        const commText = autoCommentary(b, commentaryCtx);
        const score = b.TeamScore || `${b.TeamRuns || 0}/${card.totalwickets || 0}`;

        return {
          over,
          ball: ballNum,
          label,
          batterId: String(b.StrikerID || ''),
          bowlerId: String(b.bowlerid || ''),
          runs,
          extras: ballExtras,
          wicket,
          shot,
          commentary: commText,
          score
        };
      });

      const runs = num(card.totalruns);
      const totalOversStr = String(card.totalovers || '0');
      const legalBalls = oversToBalls(totalOversStr);
      const runRate = String(card.currentrunrate || (legalBalls ? (runs * 6 / legalBalls).toFixed(2) : '0.00'));

      return {
        number: n,
        battingTeam: batTeamCode,
        bowlingTeam: bowlTeamCode,
        runs,
        wickets: num(card.totalwickets),
        overs: totalOversStr,
        maxOvers: num(card.revisedovers || 20) || 20,
        runRate,
        fours: batting.reduce((acc, bt) => acc + bt.fours, 0),
        sixes: batting.reduce((acc, bt) => acc + bt.sixes, 0),
        extras,
        batting,
        didNotBat: didNotBat.length ? didNotBat : allPlayers
          .filter(p => (teams.find(t => t.code === batTeamCode)?.players || []).some(x => x.id === p.id) && !batting.some(bt => bt.playerId === p.id))
          .map(p => ({ playerId: p.id, name: p.name })),
        bowling,
        fallOfWickets,
        partnerships: partnerships.length ? partnerships : derivePartnerships(batting, balls),
        overByOver: overByOver(balls),
        balls
      };
    });

    const current = {
      batters: (cs.batsmans || []).map(b => String(b.playerid || b.ID || '')).filter(Boolean),
      bowlers: (cs.bowlers || []).map(b => String(b.bowlerid || b.ID || '')).filter(Boolean)
    };

    const rawState = String(mi.State || csd.status || '').toLowerCase();
    const hasBalls = innings.some(i => i.balls.length || i.runs);
    const status = /complet|abandon|result/i.test(rawState) ? 'completed' : (hasBalls || /in progress|live/i.test(rawState) ? 'live' : 'upcoming');
    const resultText = mi.CurrInnsStatus || csd.matchstatus || mi.Result || '';
    const matchIdStr = String(mi.MatchID || mi.Matchid || (rawInnings[0]?.ltball?.[0]?.MatchID) || state.matchId);

    // Format date nicely
    let dateStr = '';
    if (mi.Startdate && /^\d{1,2}\s+\d{1,2}\s+\d{4}$/.test(mi.Startdate.trim())) {
      const parts = mi.Startdate.trim().split(/\s+/);
      dateStr = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
    } else if (mi.StartDate && /^\d{1,2}\s+\d{1,2}\s+\d{4}$/.test(mi.StartDate.trim())) {
      const parts = mi.StartDate.trim().split(/\s+/);
      dateStr = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
    } else {
      dateStr = mi.MatchDate || mi.Startdate || mi.StartDate || '';
    }

    const timeStr = mi.Time || mi.MatchTime || mi.starttimeGMT || '';

    const onFieldUmpires = [mi.Umpire1, mi.Umpire2].filter(Boolean).map(u => ({ name: String(u) }));
    const thirdUmpire = mi.Umpire3 ? { name: String(mi.Umpire3) } : null;
    const matchReferee = mi.MatchReferee ? { name: String(mi.MatchReferee) } : null;

    const pomName = mi.manofthematch || '';
    const pomPlayer = pomName ? allPlayers.find(p => p.name.toLowerCase() === pomName.toLowerCase() || pomName.toLowerCase().includes(p.name.toLowerCase())) : null;
    const pomId = pomPlayer ? pomPlayer.id : '';

    return {
      match: {
        id: matchIdStr,
        matchNumber: mi.KnockOut || mi.Desc || mi.MatchName || '',
        status,
        result: status === 'completed' ? resultText : '',
        liveText: status === 'live' ? resultText : '',
        winningTeam: mi.WonTeamName ? (mi.WonTeamName === mi.Home ? homeCode : (mi.WonTeamName === mi.Away ? awayCode : mi.WonTeamName)) : '',
        date: dateStr,
        time: timeStr,
        timezone: state.config.feeds.timezoneLabel || 'GST',
        venue: mi.Venue || csd.Venue || '',
        city: mi.city || csd.city || '',
        season: mi.season || (state.config.seasonNames || {})[String(mi.competitionid || state.compId)] || '',
        tournament: mi.series || '',
        toss: mi['Toss Decision'] || mi.TossDecision || '',
        onFieldUmpires,
        thirdUmpire,
        matchReferee,
        playerOfTheMatch: pomName ? {
          playerId: pomId,
          name: pomName,
          team: pomPlayer ? (xiHome.some(p => p.id === pomId) ? homeCode : awayCode) : '',
          text: pomId ? pomFigures(pomId, innings) : ''
        } : null
      },
      teams,
      innings,
      current
    };
  }

  /**
   * Adapter: stats provider scorecard feeds -> the shape normalizeMatch() reads (see docs/match-center-page.md).
   * One folder per match (config.feeds.scorecard): scoreboard.json, fullscorecard.json, commentary_1.json / commentary_2.json
   * (one per innings), wagonwheel.json, MatchInfoPartnership.json. Every provider field name lives in this function and its helpers.
   */
  function mapScorecardFeeds(f) {
    const sb = f.scoreboard || {};
    const fc = f.fullscorecard || {};
    const info = (Array.isArray(f.info) && f.info[0] && f.info[0][0]) || {};
    const squad = new Map(((f.squad && f.squad.Player) || []).map(p => [String(p.PlayerID), p]));
    const cardInnings = ((fc.ltinning && fc.ltinning.ltinn) || []).slice().sort((a, b) => num(a.inningsno) - num(b.inningsno));
    const sbInnings = sb.innings || [];
    const wagon = ((f.wagonwheel && f.wagonwheel.FixtureCard1) || []).slice().sort((a, b) => num(a.BallID) - num(b.BallID));
    const xi = fc.currentscore || {};

    // Which XI belongs to which team: match the XI's ids against each innings' batting and bowling cards
    const homeCode = sb.HomeTeamPrefix || '';
    const awayCode = sb.AwayTeamPrefix || '';
    const teamOfXI = list => {
      const ids = new Set((list || []).map(p => String(p.PlayerID)));
      for (const inn of cardInnings) {
        const s = sbInnings.find(x => String(x.ID) === String(inn.inningsno)) || {};
        if ((inn.ltbattingcard || []).some(b => ids.has(String(b.id)))) return s.BatClubPrefix;
        if ((inn.ltbowlingcard || []).some(b => ids.has(String(b.id)))) return s.BowlClubPrefix;
      }
      return '';
    };
    const xiA = xi.PlayingXITeamA || [];
    const xiB = xi.PlayingXITeamB || [];
    let codeA = teamOfXI(xiA) || homeCode;
    let codeB = teamOfXI(xiB) || (codeA === homeCode ? awayCode : homeCode);

    // Batting hand and bowling style from the cards (the XI lists do not have them)
    const hands = new Map();
    const styles = new Map();
    cardInnings.forEach(inn => {
      (inn.ltbattingcard || []).forEach(b => { if (b.BattingTypeID) hands.set(String(b.id), String(b.BattingTypeID).toUpperCase()); });
      (inn.ltbowlingcard || []).forEach(b => { if (b.BowlingType) styles.set(String(b.id), b.BowlingType); });
    });
    wagon.forEach(w => {
      const id = String(w.StrikerID);
      if (!hands.has(id) && (w.BatType === 1 || w.BatType === 2)) hands.set(id, w.BatType === 2 ? 'LHB' : 'RHB');
    });

    const byName = new Map();
    const mapPlayer = p => {
      const id = String(p.PlayerID);
      const sq = squad.get(id) || {};
      const hand = hands.get(id) || (sq.BattingType ? (/left/i.test(sq.BattingType) ? 'LHB' : 'RHB') : '');
      const out = {
        id,
        name: sq.Playername || titleCase(p.FullName || p.Name),
        role: feedRole(sq.Role, p, styles.has(id)),
        battingHand: hand,
        bowlingStyle: sq.BowlingType || '',
        bowlingCode: styles.get(id) || '',
        country: sq.Country || '',
        image: state.config.feeds.playerImage ? state.config.feeds.playerImage.replace('{playerId}', encodeURIComponent(id)) : '',
        isCaptain: String(p.isCaptain) === '1',
        isKeeper: String(p.isWK) === '1',
        tag: p.ImpactIn ? 'impact' : (p.ImpactOut ? 'replaced' : null)
      };
      byName.set(upper(p.FullName), out);
      byName.set(upper(out.name), out);
      byName.set(upper(p.Name), out);
      return out;
    };
    const buildTeam = (code, list) => {
      const all = list.map(mapPlayer);
      return { code, players: all.filter(p => !p.tag), substitutes: all.filter(p => p.tag) };
    };
    const teams = [buildTeam(codeA, xiA), buildTeam(codeB, xiB)];
    // Home team on the left of the banner
    if (codeB && codeB === homeCode) teams.reverse();
    const playerById = id => teams.reduce((hit, t) => hit || t.players.concat(t.substitutes).find(p => p.id === String(id)), null);
    const idByName = name => { const p = byName.get(upper(name)); return p ? p.id : ''; };
    const nameOf = (id, fallback) => { const p = playerById(id); return p ? p.name : titleCase(fallback); };

    const partnershipBlocks = (Array.isArray(f.info) ? f.info : []).filter(block => Array.isArray(block) && block[0] && 'Player1ID' in block[0]);

    // Before the start the feed sends two empty innings cards: skip innings with no team and no batters
    const started = card => sbInnings.some(x => String(x.ID) === String(card.inningsno)) || (card.ltbattingcard || []).length;
    const innings = cardInnings.filter(started).map(card => {
      const n = num(card.inningsno);
      const s = sbInnings.find(x => String(x.ID) === String(card.inningsno)) || {};
      const batIds = new Set((card.ltbattingcard || []).map(b => String(b.id)));
      const caps = id => playerById(id) || {};

      const batting = (card.ltbattingcard || []).map(b => {
        const notOut = /not out/i.test(b.dismissal || '');
        return {
          playerId: String(b.id),
          name: nameOf(b.id, b.playerFullName),
          battingHand: String(b.BattingTypeID || caps(b.id).battingHand || '').toUpperCase(),
          isCaptain: !!caps(b.id).isCaptain,
          isKeeper: !!caps(b.id).isKeeper,
          dismissal: notOut ? 'not out' : (b.dismissal || ''),
          isOut: !notOut && !/retired hurt/i.test(b.dismissal || ''),
          runs: num(b.runs), balls: num(b.balls), dots: num(b._0s), fours: num(b._4s), sixes: num(b._6s),
          strikeRate: fixed(b.sr)
        };
      });

      const didNotBat = String(card.YettoBat || '').split(',').map(x => x.trim()).filter(Boolean)
        .map(name => ({ playerId: idByName(name), name: nameOf(idByName(name), name) }));

      const bowling = (card.ltbowlingcard || []).map(b => ({
        playerId: String(b.id),
        name: nameOf(b.id, b.playerFullName),
        bowlingCode: b.BowlingType || '',
        overs: String(b.overs || '0'), maidens: num(b.maiden), runs: num(b.runs), wickets: num(b.wickets),
        economy: fixed(b.econ), dots: num(b.dotball), fours: num(b.boundary), sixes: num(b.six),
        wides: num(b.wd), noBalls: num(b.nb)
      }));

      // "1-23 (SEDIQ,2.6), 2-26 (GULBADIN,3.2)" -> name as on the batting card
      const cardByShort = new Map((card.ltbattingcard || []).map(b => [upper(String(b.player || '').replace(/[†*]/g, '')), String(b.id)]));
      const fallOfWickets = [];
      String(card.fallofwicketsstr || '').replace(/(\d+)-(\d+)\s*\(([^,]+),\s*([\d.]+)\)?/g, (m, w, score, name, over) => {
        const id = cardByShort.get(upper(name)) || idByName(name);
        fallOfWickets.push({ wicket: num(w), score: num(score), playerId: id, playerName: nameOf(id, name), over });
        return m;
      });

      const balls = mapBalls(n, card, wagon.filter(w => num(w.InningsID) === n), f.commentary && f.commentary[n - 1], fallOfWickets, idByName);

      // Partnerships: the provider block whose batters played in this innings
      const block = partnershipBlocks.find(bl => bl.some(p => batIds.has(String(p.Player1ID)) || batIds.has(String(p.Player2ID)))) || [];
      const partnerships = !block.length ? derivePartnerships(batting, balls) : block.map(p => ({
        wicket: parseInt(p.Wkt2_, 10) || 0,
        runs: num(p.TotalRuns),
        balls: num(p.TotalBalls),
        extras: Math.max(0, num(p.TotalRuns) - num(p.Runs1_) - num(p.Runs2_)),
        batter1: { playerId: String(p.Player1ID), name: nameOf(p.Player1ID, p.Player1FullName), runs: num(p.Runs1_), balls: num(p.ball1_) },
        batter2: { playerId: String(p.Player2ID), name: nameOf(p.Player2ID, p.Player2FullName), runs: num(p.Runs2_), balls: num(p.ball2_) }
      }));

      const e = (card.ltextras && card.ltextras[0]) || {};
      const runs = num(s.Runs);
      const legal = oversToBalls(s.Overs);
      return {
        number: n,
        battingTeam: s.BatClubPrefix || '',
        bowlingTeam: s.BowlClubPrefix || '',
        runs,
        wickets: num(s.Wickets),
        overs: String(s.Overs || '0'),
        maxOvers: n > 2 ? 1 : 20,
        runRate: legal ? (runs * 6 / legal).toFixed(2) : '0.00',
        fours: num(s.Fours),
        sixes: num(s.Sixes),
        extras: { total: num(e.total), wides: num(e.wide), noBalls: num(e.noball), legByes: num(e.legbyes), byes: num(e.byes), penalty: num(e.penality) },
        batting, didNotBat, bowling, fallOfWickets, partnerships,
        overByOver: overByOver(balls),
        balls
      };
    });

    // Include any extra innings present in scoreboard.json (e.g. Super Over ID 3, 4) not in fullscorecard.json
    sbInnings.forEach(s => {
      const n = num(s.ID);
      if (!n || innings.some(inn => inn.number === n)) return;
      const runs = num(s.Runs);
      const legal = oversToBalls(s.Overs);
      innings.push({
        number: n,
        battingTeam: s.BatClubPrefix || '',
        bowlingTeam: s.BowlClubPrefix || '',
        runs,
        wickets: num(s.Wickets),
        overs: String(s.Overs || '0'),
        maxOvers: n > 2 ? 1 : 20,
        runRate: legal ? (runs * 6 / legal).toFixed(2) : '0.00',
        fours: num(s.Fours),
        sixes: num(s.Sixes),
        extras: { total: 0, wides: 0, noBalls: 0, legByes: 0, byes: 0, penalty: 0 },
        batting: [], didNotBat: [], bowling: [], fallOfWickets: [], partnerships: [],
        overByOver: [],
        balls: []
      });
    });
    innings.sort((a, b) => a.number - b.number);

    // Header strip: current batters and bowlers with full live stats from scoreboard.json
    const current = {
      batters: (sb.BatterInfo || []).map(b => {
        const id = idByName(b.Name) || idByName(b.ShortName) || '';
        const p = id ? playerById(id) : byName.get(upper(b.Name));
        return {
          playerId: id || String(b.PlayerID || ''),
          name: (p && p.name) || titleCase(b.Name || b.ShortName),
          battingHand: String(b.BatType || (p && p.battingHand) || '').toUpperCase(),
          isStriker: String(b.IsStriker) === '1',
          isOut: String(b.Out) === '1',
          runs: num(b.Runs),
          balls: num(b.Balls),
          dots: num(b.Dots),
          fours: num(b.Fours),
          sixes: num(b.Sixes),
          strikeRate: fixed(b.SR)
        };
      }),
      bowlers: (sb.BowlerInfo || []).map(b => {
        const id = idByName(b.Name) || idByName(b.ShortName) || '';
        const p = id ? playerById(id) : byName.get(upper(b.Name));
        const cardBowler = cardInnings.reduce((hit, inn) => {
          return hit || (inn.ltbowlingcard || []).find(x => (id && String(x.id) === String(id)) || upper(x.playerFullName) === upper(b.Name) || upper(x.player) === upper(b.ShortName));
        }, null);
        return {
          playerId: id || String(b.PlayerID || ''),
          name: (p && p.name) || titleCase(b.Name || b.ShortName),
          bowlingCode: b.BowlType || (cardBowler && cardBowler.BowlingType) || (p && (p.bowlingCode || p.bowlingStyle)) || '',
          overs: String(b.Overs || '0'),
          runs: num(b.Runs),
          wickets: num(b.Wickets),
          economy: fixed(b.Economy),
          maidens: num(b.Maiden),
          balls: num(b.Balls),
          fours: num(cardBowler ? (cardBowler.boundary || cardBowler.fours) : b.Fours),
          sixes: num(cardBowler ? (cardBowler.six || cardBowler.sixes) : b.Sixes),
          dots: num(cardBowler ? (cardBowler.dotball || cardBowler.dots) : b.Dots)
        };
      })
    };

    const stateText = String(sb.state || '');
    const hasBalls = innings.some(i => i.balls.length || i.runs);
    const status = /complet|abandon|no result|result/i.test(stateText) ? 'completed' : (hasBalls ? 'live' : 'upcoming');
    const resultText = String(sb.status || '').replace(/\bWon\b/, 'won');
    const when = istToLocal(sb.Date, state.config.feeds.timeOffsetMinutes);
    const pomName = info.Player_of_the_match || '';
    const pomId = idByName(pomName);

    return {
      match: {
        id: String(sb.MatchID || state.matchId),
        matchNumber: info.Match_Number || sb.MatchTitle || '',
        status,
        result: status === 'completed' ? resultText : '',
        liveText: status === 'live' ? resultText : '',
        winningTeam: ((fc.Manhatten && fc.Manhatten.Result && fc.Manhatten.Result[0]) || {}).Prefix || '',
        date: when.date,
        time: when.time,
        timezone: when.time ? (state.config.feeds.timezoneLabel || '') : '',
        venue: String(info.Venue || titleCase(sb.Venue) || '').replace(/\s*,\s*/g, ', '),
        season: (state.config.seasonNames || {})[String(sb.compid)] || '',
        tournament: info.Tournament || titleCase(sb.CompName) || '',
        toss: String(info.Toss || '').replace(/\bchoose\b/i, 'chose'),
        onFieldUmpires: String(info.Umpires || '').split(',').map(x => x.trim()).filter(Boolean).map(name => ({ name })),
        thirdUmpire: info.Third_umpire ? { name: info.Third_umpire } : null,
        matchReferee: info.Match_Refree ? { name: info.Match_Refree } : null,
        playerOfTheMatch: pomName ? {
          playerId: pomId,
          name: nameOf(pomId, pomName),
          team: (teams.find(t => t.players.concat(t.substitutes).some(p => p.id === pomId)) || {}).code || '',
          text: pomFigures(pomId, innings)
        } : null
      },
      teams,
      innings,
      current
    };
  }

  /**
   * Adapter: ball by ball for one innings: commentary (newest first; extras, wickets, score, text) joined in order with the
   * wagon wheel (oldest first; player ids and shot position). Either feed alone still works.
   */
  function mapBalls(n, card, wagon, commentary, fallOfWickets, idByName) {
    const rows = ((commentary && commentary.FixtureCard) || []).slice().reverse();
    const out = [];
    let w = 0;
    const source = rows.length ? rows : wagon.map(() => null);
    source.forEach((c, i) => {
      // Align with the wagon wheel on the over label
      let ww = null;
      if (rows.length) {
        if (wagon[w] && String(wagon[w].Overs || '') === String(c.Overs)) ww = wagon[w++];
        else if (wagon[w] && !wagon[w].Overs) ww = wagon[w++];
      } else {
        ww = wagon[i];
      }
      const label = String(c ? c.Overs : ww.Overs || '');
      const token = String(c ? c.Runs : (ww.Dismissal ? 'W' : ww.Runs));
      const m = token.match(/^(\d*)\s*(W|wd|nb|lb|b|p)?$/i) || [];
      const count = m[1] === '' || m[1] === undefined ? null : Number(m[1]);
      const kind = (m[2] || '').toLowerCase();
      const wagonRuns = ww ? num(ww.Runs) : null;

      let runs = 0;
      let extras = null;
      if (kind === 'wd') extras = { type: 'wide', runs: count || 1 };
      else if (kind === 'lb') extras = { type: 'legbye', runs: count || 1 };
      else if (kind === 'b') extras = { type: 'bye', runs: count || 1 };
      else if (kind === 'p') extras = { type: 'penalty', runs: count || 5 };
      else if (kind === 'nb') {
        runs = wagonRuns !== null ? wagonRuns : Math.max(0, (count || 1) - 1);
        extras = { type: 'noball', runs: 1 };
      } else runs = wagonRuns !== null ? wagonRuns : (count || 0);

      const text = c ? String(c.Commentry || '').trim() : '';
      const names = text.match(/^(.+?)\s+to\s+(.+?),/);
      const batterId = ww ? String(ww.StrikerID) : idByName(names && names[2]);
      const bowlerId = ww ? String(ww.bowlerid) : idByName((c && c.BowlerDescription) || (names && names[1]));

      let wicket = null;
      if (kind === 'w' || (ww && num(ww.Dismissal) && !c)) {
        const how = (text.match(/Out\s*\[([^\]]+)\]/i) || [])[1] || '';
        const fow = fallOfWickets.find(x => x.over === label);
        const outId = (fow && fow.playerId) || batterId;
        const row = (card.ltbattingcard || []).find(b => String(b.id) === String(outId));
        wicket = {
          kind: how.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(),
          playerOutId: outId,
          bowlerCredited: !/run\s*out|retired|obstruct|timed/i.test(how),
          fielder: null,
          dismissal: row ? row.dismissal : ''
        };
      }

      const over = parseInt(label, 10) || 0;
      out.push({
        over,
        ball: num(label.split('.')[1]),
        label,
        batterId,
        bowlerId,
        runs,
        extras,
        wicket,
        shot: ww && !(extras && extras.type === 'wide') ? wagonShot(ww, runs) : null,
        commentary: tidyCommentary(text),
        score: c ? c.Teamscore : (ww.TeamScore || '')
      });
    });
    return out;
  }

  // Provider wagon wheel: a 600 x 600 picture with the striker at (300, 259) and the rope a circle of radius
  // ~283 round (300, 300). WWAngle is measured clockwise from straight up the picture, which is behind the
  // striker (the striker stands off-centre towards their own end), so straight down the ground is 180.
  // Converted here to the page's convention (0 = straight down the ground, 1 = rope).
  const WAGON_PIC = { sx: 300, sy: 259, cx: 300, cy: 300, r: 283 };

  // Position name fallback angles for shots without exact (x, y) coordinates
  const POSITION_ANGLES = {
    'fine leg': 225, 'deep fine leg': 225, 'short fine leg': 225,
    'square leg': 270, 'deep square leg': 270, 'short square leg': 270,
    'backward square leg': 245, 'deep backward square leg': 245,
    'mid-wicket': 305, 'deep mid-wicket': 305, 'mid wicket': 305, 'deep mid wicket': 305,
    'cow corner': 315,
    'mid-on': 345, 'long-on': 345, 'mid on': 345, 'long on': 345,
    'straight': 0, 'down the ground': 0,
    'mid-off': 15, 'long-off': 15, 'mid off': 15, 'long off': 15,
    'cover': 55, 'deep cover': 55, 'extra cover': 45, 'deep extra cover': 45,
    'point': 90, 'backward point': 105, 'deep backward point': 105, 'deep point': 90,
    'gully': 115, 'short third': 135, 'third man': 135, 'deep third man': 135
  };

  /**
   * Adapter: provider wagon wheel point -> { angle, distance } in the page's convention (see WAGON_PIC)
   */
  function wagonShot(ww, runs) {
    const x = num(ww.WagonWheelX !== undefined ? ww.WagonWheelX : ww.WWX);
    const y = num(ww.WagonWheelY !== undefined ? ww.WagonWheelY : ww.WWY);
    if (!x && !y) {
      const area = String(ww.AdvWagonWheel || ww.fieldPosition || '').trim().toLowerCase();
      if (area && POSITION_ANGLES[area] !== undefined) {
        const angle = POSITION_ANGLES[area];
        const distance = runs === 6 ? 1.08 : (runs === 4 ? 1.0 : (runs === 0 ? 0.35 : 0.65));
        return { angle, distance };
      }
      return null;
    }
    const dx = x - WAGON_PIC.sx;
    const dy = y - WAGON_PIC.sy;
    const len = Math.hypot(dx, dy);
    // Distance from the striker to the rope along this line
    const ux = dx / (len || 1);
    const uy = dy / (len || 1);
    const ox = WAGON_PIC.sx - WAGON_PIC.cx;
    const oy = WAGON_PIC.sy - WAGON_PIC.cy;
    const bq = ox * ux + oy * uy;
    const toRope = -bq + Math.sqrt(Math.max(0, bq * bq - (ox * ox + oy * oy - WAGON_PIC.r * WAGON_PIC.r)));
    let distance = len / toRope;
    if (runs === 4 || runs === 6) distance = Math.max(distance, 1);
    if (runs === 6) distance = Math.max(distance, 1.08);
    const raw = ww.WWAngle !== undefined && ww.WWAngle !== null && ww.WWAngle !== '' ? Number(ww.WWAngle) : Math.atan2(dy, dx) * 180 / Math.PI + 90;
    return { angle: Math.round((((raw + 180) % 360) + 360) % 360), distance: Math.round(Math.min(distance, 1.1) * 100) / 100 };
  }

  /**
   * Adapter: partnerships worked out from the balls, used when MatchInfoPartnership.json is missing.
   * The batting card is in batting order, so the pair at the crease is known: each wicket brings in the next batter.
   */
  function derivePartnerships(batting, balls) {
    if (batting.length < 2 || !balls.length) return [];
    const order = batting.map(b => b.playerId);
    let next = 2;
    let pair = [order[0], order[1]];
    const list = [];
    const start = () => ({ wicket: list.length + 1, runs: 0, balls: 0, extras: 0, ids: pair.slice(), r: {}, b: {} });
    let cur = start();
    balls.forEach(x => {
      const legal = !x.extras || (x.extras.type !== 'wide' && x.extras.type !== 'noball');
      cur.runs += x.runs + (x.extras ? x.extras.runs : 0);
      cur.extras += x.extras ? x.extras.runs : 0;
      if (legal) cur.balls++;
      cur.r[x.batterId] = (cur.r[x.batterId] || 0) + x.runs;
      if (!x.extras || x.extras.type !== 'wide') cur.b[x.batterId] = (cur.b[x.batterId] || 0) + 1;
      if (x.wicket) {
        list.push(cur);
        const out = pair.indexOf(String(x.wicket.playerOutId));
        if (next < order.length) pair[out === -1 ? 0 : out] = order[next++];
        else pair = [];
        cur = start();
      }
    });
    if (pair.length === 2 && (cur.balls || cur.runs)) list.push(cur);
    const side = (p, id) => {
      const bat = batting.find(b => b.playerId === id) || {};
      return { playerId: id, name: bat.name || '', runs: p.r[id] || 0, balls: p.b[id] || 0 };
    };
    return list.map(p => ({ wicket: p.wicket, runs: p.runs, balls: p.balls, extras: p.extras, batter1: side(p, p.ids[0]), batter2: side(p, p.ids[1]) }));
  }

  /**
   * Helper: runs and wickets per over, with running totals (Manhattan & Worm)
   */
  function overByOver(balls) {
    const rows = [];
    let total = 0;
    let wicketsTotal = 0;
    balls.forEach(x => {
      let row = rows[rows.length - 1];
      if (!row || row.over !== x.over + 1) rows.push(row = { over: x.over + 1, runs: 0, wickets: 0, total: 0, wicketsTotal: 0 });
      const r = x.runs + (x.extras ? x.extras.runs : 0);
      row.runs += r;
      total += r;
      if (x.wicket) { row.wickets++; wicketsTotal++; }
      row.total = total;
      row.wicketsTotal = wicketsTotal;
    });
    return rows;
  }

  /**
   * Helper: Player of the Match figures, e.g. "58 (36)" or "24* (15) & 2/18"
   */
  function pomFigures(id, innings) {
    if (!id) return '';
    const parts = [];
    innings.forEach(inn => {
      const bat = inn.batting.find(b => b.playerId === id);
      if (bat && bat.balls) parts.push(`${bat.runs}${bat.isOut ? '' : '*'} (${bat.balls})`);
      const bowl = inn.bowling.find(b => b.playerId === id);
      if (bowl && bowl.wickets) parts.push(`${bowl.wickets}/${bowl.runs}`);
    });
    return parts.join(' & ');
  }

  /**
   * Helper: commentary line in title case.
   * "DAVID PAYNE to HAIDER ALI, Out [Caught], 0 run " -> "David Payne to Haider Ali, OUT (Caught), 0 run"
   */
  function tidyCommentary(text) {
    const m = String(text || '').match(/^(.+?)\s+to\s+(.+?),\s*(.*)$/);
    if (!m) return String(text || '').trim();
    const rest = m[3].trim().replace(/Out\s*\[([^\]]+)\]/i, (s, how) => `OUT (${how.replace(/([a-z])([A-Z])/g, '$1 $2')})`).replace(/,\s*$/, '');
    return `${titleCase(m[1])} to ${titleCase(m[2])}, ${rest}`;
  }

  /**
   * Helper: feed date/time -> { date: "2025-12-02", time: "6:30 PM" }.
   * Scorecard feed times are IST ("Dec  2 2025  8:00PM"); the fixtures feed shows the same match at 18:30 UAE.
   */
  function istToLocal(value, offsetMinutes) {
    const m = String(value || '').match(/([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (!m) return { date: '', time: '' };
    const month = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[1].toLowerCase()) / 3;
    let hours = Number(m[4]) % 12 + (/pm/i.test(m[6]) ? 12 : 0);
    const d = new Date(Date.UTC(Number(m[3]), month, Number(m[2]), hours, Number(m[5])) + (Number(offsetMinutes) || 0) * 60000);
    const pad = v => String(v).padStart(2, '0');
    hours = d.getUTCHours();
    return {
      date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
      time: `${hours % 12 || 12}:${pad(d.getUTCMinutes())} ${hours < 12 ? 'AM' : 'PM'}`
    };
  }

  /**
   * Helper: role from the squad feed; otherwise keeper from the XI, bowler if they bowled, else batter
   */
  function feedRole(squadRole, p, bowled) {
    if (String(p.isWK) === '1') return 'wicketkeeper';
    const r = String(squadRole || p.Skills || '').toLowerCase();
    if (/keep/.test(r)) return 'wicketkeeper';
    if (/all/.test(r)) return 'allrounder';
    if (/bowl/.test(r)) return 'bowler';
    if (/bat/.test(r)) return 'batter';
    return bowled ? 'bowler' : 'batter';
  }

  /**
   * Helper: "19.4" -> 118 balls
   */
  function oversToBalls(overs) {
    const [o, b] = String(overs || '0').split('.');
    return num(o) * 6 + num(b);
  }

  /**
   * Helper: number from a feed value (0 when missing)
   */
  function num(v) {
    const n = Number(v);
    return isFinite(n) ? n : 0;
  }

  /**
   * Helper: two decimals ("123.08"), or the value as sent when it is not a number
   */
  function fixed(v) {
    const n = Number(v);
    return isFinite(n) ? n.toFixed(2) : String(v || '-');
  }

  /**
   * Helper: trimmed upper case, for matching names across feeds
   */
  function upper(v) {
    return String(v || '').trim().replace(/\s+/g, ' ').toUpperCase();
  }

  /**
   * Helper: "KOHLER-CADMORE" -> "Kohler-Cadmore"
   */
  function titleCase(v) {
    return String(v || '').trim().toLowerCase().replace(/(^|[\s\-'(])([a-z])/g, (m, sep, ch) => sep + ch.toUpperCase());
  }

  /**
   * Helper: team code from a code, alias or full name (config.teams / config.teamAliases)
   */
  function teamCode(value) {
    const v = String(value || '').trim();
    if (!v) return '';
    if (state.config.teamAliases[v]) return state.config.teamAliases[v];
    if (state.config.teams[v]) return v;
    const byName = Object.keys(state.config.teams).find(code => state.config.teams[code].name.toLowerCase() === v.toLowerCase());
    return byName || v;
  }

  const TEAM_SQUAD_ABBR = {
    'ADKR': 'ADKR',
    'DV': 'DV',
    'DC': 'DC',
    'GG': 'GG',
    'MI': 'MI',
    'SW': 'SW',
    'MIE': 'MI',
    'VIPERS': 'DV',
    'CAPITALS': 'DC',
    'GIANTS': 'GG',
    'EMIRATES': 'MI',
    'WARRIORS': 'SW',
    'WARRIORZ': 'SW',
    'ABU DHABI KNIGHT RIDERS': 'ADKR',
    'DESERT VIPERS': 'DV',
    'DUBAI CAPITALS': 'DC',
    'GULF GIANTS': 'GG',
    'MI EMIRATES': 'MI',
    'SHARJAH WARRIORZ': 'SW',
    'SHARJAH WARRIORS': 'SW'
  };

  /**
   * Helper: standard 2-4 letter team abbreviation for squad assets (/assets/squad/<abbr>-*.png)
   */
  function teamSquadAbbr(value) {
    const v = String(value || '').trim();
    if (!v) return '';
    const upper = v.toUpperCase();
    if (TEAM_SQUAD_ABBR[upper]) return TEAM_SQUAD_ABBR[upper];
    const resolved = teamCode(v);
    if (resolved && TEAM_SQUAD_ABBR[resolved.toUpperCase()]) return TEAM_SQUAD_ABBR[resolved.toUpperCase()];
    return upper;
  }

  /**
   * Helper: team by code (a blank team when unknown)
   */
  function team(code) {
    return state.data.teams.find(t => t.code === code) || { code, name: code, logo: '', color: '#38004f', players: [], substitutes: [] };
  }

  /**
   * Helper: the first innings a team batted in, or null
   */
  function inningsOf(code) {
    return state.data.innings.find(i => i.battingTeam === code) || null;
  }

  /**
   * Helper: all innings a team batted in (including Super Over innings)
   */
  function inningsListOf(code) {
    return state.data.innings.filter(i => i.battingTeam === code);
  }

  /**
   * Helper: player by id, or null
   */
  function player(id) {
    return state.data.players.get(String(id)) || null;
  }

  /**
   * Helper: currently active innings (the latest innings with batting/bowling/runs/overs)
   */
  function activeInnings() {
    if (!state.data || !state.data.innings) return null;
    return [...state.data.innings].reverse().find(i => (i.batting && i.batting.length) || (i.bowling && i.bowling.length) || num(i.overs) > 0 || i.runs > 0) || state.data.innings[0] || null;
  }

  /**
   * Helper: team shown first: the batting side of the active innings, otherwise the side that batted first
   */
  function defaultTeam() {
    const activeInn = activeInnings();
    if (activeInn && activeInn.battingTeam) return activeInn.battingTeam;
    return (state.data.innings && state.data.innings[0] && state.data.innings[0].battingTeam) || (state.data.teams && state.data.teams[0] && state.data.teams[0].code) || '';
  }

  /**
   * Events: delegated, so re-renders keep working
   */
  function bindEvents() {
    els.tabs.addEventListener('click', e => {
      const btn = e.target.closest('.mc-tab');
      if (!btn) return;
      setTab(btn.dataset.tab, true);
    });

    els.tabs.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      let i = TABS.indexOf(state.tab);
      if (e.key === 'ArrowLeft') i = (i - 1 + TABS.length) % TABS.length;
      if (e.key === 'ArrowRight') i = (i + 1) % TABS.length;
      if (e.key === 'Home') i = 0;
      if (e.key === 'End') i = TABS.length - 1;
      setTab(TABS[i], true);
      document.getElementById(`mcTab-${TABS[i]}`).focus();
    });

    window.addEventListener('hashchange', () => {
      const t = window.location.hash.replace('#', '').toLowerCase();
      if (TABS.includes(t) && t !== state.tab) setTab(t, false);
    });

    els.panel.addEventListener('click', e => {
      const teamBtn = e.target.closest('button[data-team]');
      if (teamBtn) {
        if (teamBtn.dataset.team === state.team) return;
        state.team = teamBtn.dataset.team;
        state.filters = { event: 'all', batter: 'all', bowler: 'all' };
        state.wagonRuns = 'all';
        state.wagonSide = '';
        state.expanded = '';
        state.commentaryOvers = state.config.commentaryOversPerPage;
        renderPanel(true);
        return;
      }

      if (e.target.closest('.mc-filter-toggle')) {
        state.filtersOpen = !state.filtersOpen;
        renderPanel();
        return;
      }

      const runBtn = e.target.closest('button[data-runs]');
      if (runBtn) {
        const wrap = runBtn.closest('.mc-wagon');
        if (wrap && wrap.dataset.scope === 'panel') {
          state.wagonRuns = runBtn.dataset.runs;
          renderPanel();
        } else if (wrap) {
          wrap.dataset.wrun = runBtn.dataset.runs;
          refreshWagon(wrap);
        }
        return;
      }

      const sideBtn = e.target.closest('button[data-side]');
      if (sideBtn) {
        const wrap = sideBtn.closest('.mc-wagon');
        const next = wrap.dataset.wside === sideBtn.dataset.side ? '' : sideBtn.dataset.side;
        if (wrap.dataset.scope === 'panel') {
          state.wagonSide = next;
          renderPanel();
        } else {
          wrap.dataset.wside = next;
          refreshWagon(wrap);
        }
        return;
      }

      const row = e.target.closest('[data-expand]');
      if (row) {
        state.expanded = state.expanded === row.dataset.expand ? '' : row.dataset.expand;
        renderPanel();
        const again = els.panel.querySelector(`[data-expand="${row.dataset.expand}"]`);
        if (again) again.focus();
        return;
      }

      if (e.target.closest('.mc-see-more')) {
        state.commentaryOvers += state.config.commentaryOversPerPage;
        renderPanel();
      }
    });

    els.panel.addEventListener('keydown', e => {
      const row = e.target.closest('[data-expand]');
      if (row && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        row.click();
      }
    });

    els.panel.addEventListener('change', e => {
      const sel = e.target.closest('select[data-filter]');
      if (!sel) return;
      state.filters[sel.dataset.filter] = sel.value;
      state.commentaryOvers = state.config.commentaryOversPerPage;
      renderPanel();
    });
  }

  /**
   * Switch tab; updateHash writes #<tab> to the URL (full path + query, because of the <base href>)
   */
  function setTab(tab, updateHash) {
    if (!TABS.includes(tab)) return;
    const changed = tab !== state.tab;
    state.tab = tab;
    state.expanded = '';
    // Full path: maintain clean URL structure when switching tabs
    if (updateHash && window.history && window.history.replaceState) {
      const isCleanRoute = /\/(match-center\/[0-9a-zA-Z_-]+|[0-9a-f-]{36})/i.test(window.location.pathname);
      const cleanSearch = (isCleanRoute || !state.matchId) ? (window.location.search || '') : `?match=${encodeURIComponent(state.matchId)}`;
      window.history.replaceState(null, '', `${window.location.pathname}${cleanSearch}#${tab}`);
    }
    renderTabs(changed);
    renderMini();
    const ghost = changed ? detachPanel() : null;
    renderPanel();
    if (ghost) crossFadePanel(ghost);
  }

  /**
   * Helper: true when the visitor asked for less motion
   */
  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /**
   * Helper: add the lime pill that sits behind the active tab and slides between tabs
   */
  function initTabPill() {
    els.pill = document.createElement('span');
    els.pill.className = 'mc-tab-pill';
    els.pill.setAttribute('aria-hidden', 'true');
    els.tabs.prepend(els.pill);
    els.tabs.classList.add('has-pill');
    // Tab widths change when the web font loads and with the viewport: keep the pill on the active tab
    if ('ResizeObserver' in window) {
      const observer = new ResizeObserver(() => {
        if (!pillState.frame) placePill(false);
      });
      els.tabs.querySelectorAll('.mc-tab').forEach(btn => observer.observe(btn));
    }
  }

  const pillState = { x: 0, y: 0, w: 0, h: 0, frame: 0 };

  /**
   * Helper: move the pill onto the active tab; animate slides it from where it is now (ease-out cubic)
   */
  function placePill(animate) {
    const btn = els.tabs.querySelector('.mc-tab.active');
    if (!els.pill || !btn) return;
    cancelAnimationFrame(pillState.frame);
    pillState.frame = 0;
    const set = (x, y, w, h) => {
      Object.assign(pillState, { x, y, w, h });
      els.pill.style.transform = `translate(${x}px, ${y}px)`;
      els.pill.style.width = `${w}px`;
      els.pill.style.height = `${h}px`;
    };
    if (!animate || !pillState.w || reduceMotion()) {
      set(btn.offsetLeft, btn.offsetTop, btn.offsetWidth, btn.offsetHeight);
      return;
    }
    const from = { ...pillState };
    const start = performance.now();
    // The target is read every frame, so a resize mid-slide still lands on the tab
    const step = now => {
      const t = Math.min(1, (now - start) / TAB_ANIM_MS);
      const k = 1 - Math.pow(1 - t, 3);
      set(from.x + (btn.offsetLeft - from.x) * k, from.y + (btn.offsetTop - from.y) * k,
        from.w + (btn.offsetWidth - from.w) * k, from.h + (btn.offsetHeight - from.h) * k);
      pillState.frame = t < 1 ? requestAnimationFrame(step) : 0;
    };
    pillState.frame = requestAnimationFrame(step);
  }

  const teamPillState = { x: 0, y: 0, w: 0, h: 0, frame: 0 };
  let teamObserver = null;

  /**
   * Helper: move the pill onto the active team button; animate slides it from where it is now (ease-out cubic)
   */
  function placeTeamPill(animate) {
    const toggle = els.panel && els.panel.querySelector('.mc-team-toggle');
    if (!toggle) return;
    const pill = toggle.querySelector('.mc-team-pill');
    const btn = toggle.querySelector('.mc-team-btn.active');
    if (!pill || !btn) return;
    cancelAnimationFrame(teamPillState.frame);
    teamPillState.frame = 0;
    const set = (x, y, w, h) => {
      Object.assign(teamPillState, { x, y, w, h });
      pill.style.transform = `translate(${x}px, ${y}px)`;
      pill.style.width = `${w}px`;
      pill.style.height = `${h}px`;
    };
    if (!animate || !teamPillState.w || reduceMotion()) {
      set(btn.offsetLeft, btn.offsetTop, btn.offsetWidth, btn.offsetHeight);
      return;
    }
    const from = { ...teamPillState };
    const start = performance.now();
    const step = now => {
      const t = Math.min(1, (now - start) / TAB_ANIM_MS);
      const k = 1 - Math.pow(1 - t, 3);
      set(from.x + (btn.offsetLeft - from.x) * k, from.y + (btn.offsetTop - from.y) * k,
        from.w + (btn.offsetWidth - from.w) * k, from.h + (btn.offsetHeight - from.h) * k);
      teamPillState.frame = t < 1 ? requestAnimationFrame(step) : 0;
    };
    teamPillState.frame = requestAnimationFrame(step);
  }

  function observeTeamToggle() {
    if (!('ResizeObserver' in window)) return;
    if (teamObserver) {
      teamObserver.disconnect();
      teamObserver = null;
    }
    const toggle = els.panel && els.panel.querySelector('.mc-team-toggle');
    if (!toggle) return;
    teamObserver = new ResizeObserver(() => {
      if (!teamPillState.frame) placeTeamPill(false);
    });
    toggle.querySelectorAll('.mc-team-btn').forEach(btn => teamObserver.observe(btn));
  }

  let fadeTimer = 0;

  /**
   * Helper: move the open tab's content into a ghost layer (or null when there is nothing to fade)
   */
  function detachPanel() {
    clearTimeout(fadeTimer);
    els.panel.querySelectorAll('.mc-panel-ghost').forEach(g => g.remove());
    els.panel.classList.remove('is-switching');
    if (els.panel.hidden || !els.panel.firstChild || reduceMotion()) return null;
    const ghost = document.createElement('div');
    ghost.className = 'mc-panel-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    // Hold the old height so the page does not jump while the two tabs overlap
    els.panel.style.minHeight = `${els.panel.offsetHeight}px`;
    while (els.panel.firstChild) ghost.appendChild(els.panel.firstChild);
    return ghost;
  }

  /**
   * Helper: cross-fade the ghost (old tab) out over the freshly rendered tab, then clean up
   */
  function crossFadePanel(ghost) {
    els.panel.appendChild(ghost);
    void els.panel.offsetWidth; // restart the keyframes on a quick second switch
    els.panel.classList.add('is-switching');
    fadeTimer = setTimeout(() => {
      ghost.remove();
      els.panel.classList.remove('is-switching');
      els.panel.style.minHeight = '';
    }, TAB_ANIM_MS);
  }

  /**
   * Render: header, then the tabs, strip and panel (or a message before the toss)
   */
  function render() {
    renderHeader();
    // Before the toss there are no innings or playing XIs yet: header only
    if (!state.data.innings.length && !state.data.teams.some(t => t.players.length)) {
      showMessage('The scorecard, commentary and charts will appear here once the match starts.');
      return;
    }
    els.message.hidden = true;
    els.tabsWrap.hidden = false;
    renderTabs();
    renderMini();
    renderPanel();
  }

  /**
   * Render: result line, team banner, date and venue, page title
   */
  function renderHeader() {
    const { match, teams } = state.data;
    const [a, b] = teams;
    const status = match.status;

    let line = match.result || '';
    if (status === 'live') line = match.liveText || match.result || 'Match in progress';
    if (status === 'upcoming') line = match.toss || 'Match yet to begin';
    els.result.innerHTML = `${status === 'live' ? '<span class="mc-live-dot" aria-hidden="true"></span><span class="mc-live-label">LIVE</span> ' : ''}${escapeHTML(line)}`;

    els.banner.innerHTML = a && b ? `
      <div class="mc-banner-side is-left${isLight(a.color) ? ' is-light' : ''}" style="${bannerStyle(a)}">
        ${logoHTML(a, 'mc-banner-logo')}
        <div class="mc-banner-text">
          <span class="mc-banner-name">${escapeHTML(a.name)}</span>
          ${scoreHTML(a.code)}
        </div>
      </div>
      <span class="mc-vs" aria-label="versus">v/s</span>
      <div class="mc-banner-side is-right${isLight(b.color) ? ' is-light' : ''}" style="${bannerStyle(b)}">
        <div class="mc-banner-text">
          <span class="mc-banner-name">${escapeHTML(b.name)}</span>
          ${scoreHTML(b.code)}
        </div>
        ${logoHTML(b, 'mc-banner-logo')}
      </div>` : '';

    els.meta.innerHTML = `
      ${state.data.sample ? '<span class="mc-sample-note">Preview with sample data. This is not a real match.</span>' : ''}
      <span class="mc-meta-date">${escapeHTML(formatDate(match.date))}${status === 'upcoming' && match.time ? escapeHTML(`, ${match.time}${match.timezone ? ' ' + match.timezone : ''}`) : ''}</span>
      <span class="mc-meta-venue">${escapeHTML(match.venue || '')}</span>`;

    if (a && b) {
      let meta = null;
      const parsedUrlInfo = (typeof window.MatchUrl !== 'undefined' && window.MatchUrl.parseMatchUrl)
        ? window.MatchUrl.parseMatchUrl(window.location.pathname, window.location.search)
        : null;
      const metaMatch = {
        ...match,
        teamA: a,
        teamB: b,
        seasonSlug: (parsedUrlInfo && parsedUrlInfo.seasonSlug) || match.seasonSlug || ''
      };
      if (typeof window.MatchUrl !== 'undefined' && window.MatchUrl.generateMatchMetadata) {
        meta = window.MatchUrl.generateMatchMetadata(metaMatch);
      }
      const title = meta ? meta.title : `${a.name} vs ${b.name}${match.matchNumber ? ', ' + match.matchNumber : ''} | Match Center | DP World ILT20`;
      document.title = title;
      
      const seoMetaTitle = document.getElementById('seoMetaTitle');
      if (seoMetaTitle) seoMetaTitle.textContent = title;
      const metaTitle = document.getElementById('metaTitle');
      if (metaTitle) metaTitle.setAttribute('content', title);
      const metaDesc = document.getElementById('metaDescription');
      if (metaDesc && meta) metaDesc.setAttribute('content', meta.description);

      // OpenGraph & Twitter tags
      const ogTitle = document.querySelector('meta[property="og:title"]');
      if (ogTitle) ogTitle.setAttribute('content', title);
      const ogDesc = document.querySelector('meta[property="og:description"]');
      if (ogDesc && meta) ogDesc.setAttribute('content', meta.description);
      const twTitle = document.querySelector('meta[name="twitter:title"]');
      if (twTitle) twTitle.setAttribute('content', title);
      const twDesc = document.querySelector('meta[name="twitter:description"]');
      if (twDesc && meta) twDesc.setAttribute('content', meta.description);

      const canonicalLink = document.getElementById('canonicalLink');
      if (canonicalLink && typeof window.MatchUrl !== 'undefined') {
        const canonicalHref = 'https://www.ilt20.ae' + window.MatchUrl.buildMatchUrl(metaMatch);
        canonicalLink.setAttribute('href', canonicalHref);
      }

      const mcTitleEl = document.getElementById('mcTitle');
      if (mcTitleEl) mcTitleEl.textContent = `${a.name} vs ${b.name} Match Center`;
    }
  }

  /**
   * Helper: team colour and banner art (config.teams.<code>.banner) for a banner side
   */
  function bannerStyle(t) {
    const art = /^[\w\/.:-]+$/.test(t.banner || '') ? `;--mc-banner:url('${t.banner}')` : '';
    return `--mc-team:${safeColor(t.color)}${art}`;
  }

  /**
   * Render: banner score for a team (including any Super Over innings)
   */
  function scoreHTML(code) {
    const list = inningsListOf(code);
    if (!list.length) return '<span class="mc-banner-score is-empty">Yet to bat</span>';
    const inn = list[0];
    const superOvers = list.slice(1).map((so, idx) => {
      const label = list.length > 2 ? `SO${idx + 1}` : 'Super Over';
      const ovLabel = num(so.overs) === 1 ? 'Over' : 'Overs';
      return `<span class="mc-banner-superover">${label}: <b>${so.runs}-${so.wickets}</b> (${escapeHTML(so.overs)} ${ovLabel})</span>`;
    }).join('');
    return `
      <span class="mc-banner-score">${inn.runs}-${inn.wickets}</span>
      <span class="mc-banner-overs">(${escapeHTML(inn.overs)} Overs)</span>${superOvers}`;
  }

  /**
   * Render: active tab state (and scroll it into view on small screens); animate slides the pill
   */
  function renderTabs(animate) {
    const activeColor = '#38004f';
    const inactiveColor = '#ffffff';

    els.tabs.querySelectorAll('.mc-tab').forEach(btn => {
      const tab = btn.dataset.tab;
      const active = tab === state.tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;

      const targetColor = active ? activeColor : inactiveColor;
      const iconHtml = tabIcon(tab, targetColor);
      if (iconHtml) {
        const existingSvg = btn.querySelector('svg');
        if (existingSvg) {
          const t = document.createElement('div');
          t.innerHTML = iconHtml.trim();
          if (t.firstElementChild) existingSvg.replaceWith(t.firstElementChild);
        } else {
          const labelSpan = btn.querySelector('span');
          const t = document.createElement('div');
          t.innerHTML = iconHtml.trim();
          if (t.firstElementChild) {
            if (labelSpan) btn.insertBefore(t.firstElementChild, labelSpan);
            else btn.appendChild(t.firstElementChild);
          }
        }
      }
    });
    els.panel.setAttribute('aria-labelledby', `mcTab-${state.tab}`);
    placePill(!!animate);
    const activeBtn = els.tabs.querySelector('.mc-tab.active');
    if (activeBtn && els.tabs.scrollWidth > els.tabs.clientWidth) {
      els.tabs.scrollTo({ left: activeBtn.offsetLeft - 16, behavior: 'smooth' });
    }
  }

  /**
   * Render: current batters / bowlers strip above the panel
   */
  function renderMini() {
    const cur = state.data.current || {};
    const activeInn = activeInnings();

    if (!TABS_WITH_MINI.includes(state.tab) || !activeInn) {
      els.mini.hidden = true;
      return;
    }

    const batRows = (cur.batters || []).map(item => {
      if (item && typeof item === 'object' && item.name) {
        const matchInInn = activeInn.batting ? activeInn.batting.find(b => (item.playerId && String(b.playerId) === String(item.playerId)) || upper(b.name) === upper(item.name)) : null;
        return Object.assign({}, matchInInn || {}, item);
      }
      return activeInn.batting ? activeInn.batting.find(b => String(b.playerId) === String(item)) : null;
    }).filter(Boolean);

    const bowlRows = (cur.bowlers || []).map(item => {
      if (item && typeof item === 'object' && item.name) {
        const matchInInn = activeInn.bowling ? activeInn.bowling.find(b => (item.playerId && String(b.playerId) === String(item.playerId)) || upper(b.name) === upper(item.name)) : null;
        return Object.assign({}, matchInInn || {}, item);
      }
      return activeInn.bowling ? activeInn.bowling.find(b => String(b.playerId) === String(item)) : null;
    }).filter(Boolean);

    if (!batRows.length && !bowlRows.length) {
      els.mini.hidden = true;
      return;
    }

    els.mini.innerHTML = `
      <div class="mc-table-scroll">
        <table class="mc-mini-table">
          <caption class="visually-hidden">Batters at the crease</caption>
          <thead><tr>
            <th scope="col" class="mc-col-name">${iconBat('var(--mc-purple-2, #410f65)')} Batting</th>
            <th scope="col"><span class="visually-hidden">Batting hand</span></th>
            <th scope="col" title="Runs">R</th><th scope="col" title="Balls">B</th><th scope="col" title="Dot balls">0'S</th>
            <th scope="col">4'S</th><th scope="col">6'S</th><th scope="col" title="Strike rate">SR</th>
          </tr></thead>
          <tbody>${batRows.map(b => `
            <tr>
              <th scope="row" class="mc-col-name">${escapeHTML(b.name)}${b.isStriker ? '<span class="mc-star" title="On strike">*</span>' : (b.isOut ? '' : '<span class="mc-star" title="Not out">*</span>')}</th>
              <td>${handPill(b.battingHand)}</td>
              <td>${b.runs}</td><td>${b.balls}</td><td>${b.dots}</td><td>${b.fours}</td><td>${b.sixes}</td><td>${escapeHTML(b.strikeRate)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="mc-table-scroll">
        <table class="mc-mini-table">
          <caption class="visually-hidden">Current bowlers</caption>
          <thead><tr>
            <th scope="col" class="mc-col-name">${iconBall('var(--mc-purple-2, #410f65)')} Bowling</th>
            <th scope="col"><span class="visually-hidden">Bowling style</span></th>
            <th scope="col" title="Overs">O</th><th scope="col" title="Runs">R</th><th scope="col" title="Wickets">W</th>
            <th scope="col">4'S</th><th scope="col">6'S</th><th scope="col" title="Economy">ECO</th>
          </tr></thead>
          <tbody>${bowlRows.map(b => `
            <tr>
              <th scope="row" class="mc-col-name">${escapeHTML(b.name)}</th>
              <td>${stylePill(b.bowlingCode)}</td>
              <td>${escapeHTML(b.overs)}</td><td>${b.runs}</td><td>${b.wickets}</td><td>${b.fours || 0}</td><td>${b.sixes || 0}</td><td>${escapeHTML(b.economy)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
    els.mini.hidden = false;
  }

  /**
   * Helper: wrap content following mc-team-toggle in .mc-team-content
   */
  function wrapTeamContent(html) {
    if (typeof html !== 'string' || !html.includes('mc-team-toggle')) return html;
    const end = html.indexOf('</div>') + 6;
    return html.substring(0, end) + '<div class="mc-team-content">' + html.substring(end) + '</div>';
  }

  /**
   * Render: the open tab
   */
  function renderPanel(animateTeam) {
    const renderers = {
      scorecard: renderScorecard,
      commentary: renderCommentary,
      wagon: renderWagonPanel,
      teams: renderTeams,
      charts: renderCharts,
      info: renderInfo
    };
    // Each tab sits on one white sheet; a renderer can return [sheet, after] for blocks below it (Partnership Chart)
    const out = [].concat(renderers[state.tab]());

    const currentToggle = els.panel.querySelector('.mc-team-toggle');
    const newHasToggle = typeof out[0] === 'string' && out[0].includes('mc-team-toggle');

    if (currentToggle && newHasToggle && animateTeam) {
      currentToggle.querySelectorAll('.mc-team-btn').forEach(btn => {
        const active = btn.dataset.team === state.team;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      placeTeamPill(true);

      const sheet = els.panel.querySelector('.mc-sheet');
      if (sheet) {
        const toggleEndIdx = out[0].indexOf('</div>') + 6;
        const restHTML = out[0].substring(toggleEndIdx);
        let contentWrap = sheet.querySelector('.mc-team-content');
        if (!contentWrap) {
          while (currentToggle.nextSibling) {
            currentToggle.nextSibling.remove();
          }
          contentWrap = document.createElement('div');
          contentWrap.className = 'mc-team-content';
          sheet.appendChild(contentWrap);
        }
        contentWrap.classList.remove('is-switching');
        void contentWrap.offsetWidth;
        contentWrap.classList.add('is-switching');
        contentWrap.innerHTML = restHTML;
      }
    } else {
      els.panel.innerHTML = `<div class="mc-sheet">${wrapTeamContent(out[0])}</div>${out[1] || ''}`;
      placeTeamPill(false);
      requestAnimationFrame(() => placeTeamPill(false));
    }

    els.panel.hidden = false;
    observeTeamToggle();
    els.panel.querySelectorAll('img[data-fallback]').forEach(img => {
      img.addEventListener('error', () => {
        if (img.src.indexOf(img.dataset.fallback) === -1) img.src = img.dataset.fallback;
      }, { once: true });
    });
  }

  /**
   * Render: team switcher (two big buttons)
   */
  function teamToggleHTML() {
    return `
      <div class="mc-team-toggle has-pill" role="group" aria-label="Choose team">
        <span class="mc-team-pill" aria-hidden="true"></span>
        ${state.data.teams.map(t => `
          <button type="button" class="mc-team-btn${t.code === state.team ? ' active' : ''}" data-team="${escapeHTML(t.code)}"
            aria-pressed="${t.code === state.team ? 'true' : 'false'}">${escapeHTML(t.name)}</button>`).join('')}
      </div>`;
  }

  /**
   * Render: team summary bar (logo, score pills, optional filter button)
   */
  function teamBarHTML(withFilter) {
    const t = team(state.team);
    const list = inningsListOf(state.team);
    const inn = list[0] || null;
    const superPills = list.slice(1).map((so, idx) => {
      const label = list.length > 2 ? `SO${idx + 1}` : 'Super Over';
      const ovLabel = num(so.overs) === 1 ? 'Over' : 'Overs';
      return `<span class="mc-pill">${label}: ${so.runs}/${so.wickets} (${escapeHTML(so.overs)} ${ovLabel})</span>`;
    }).join('');
    const pills = inn ? `
      <span class="mc-pill">${inn.runs}/${inn.wickets} (${escapeHTML(inn.overs)} Overs) &nbsp;RR : ${escapeHTML(inn.runRate)}</span>
      ${superPills}
      <span class="mc-pill">4's <b>${inn.fours}</b></span>
      <span class="mc-pill">6's <b>${inn.sixes}</b></span>` : '<span class="mc-pill">Yet to bat</span>';
    return `
      <div class="mc-team-bar">
        <div class="mc-team-bar-main">
          ${logoHTML(t, 'mc-team-bar-logo')}
          <div class="mc-team-bar-pills">${pills}</div>
        </div>
        ${withFilter ? `
        <button type="button" class="mc-filter-toggle${state.filtersOpen ? ' active' : ''}" aria-expanded="${state.filtersOpen ? 'true' : 'false'}"
          aria-label="Show filters">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.5 10 19 14 21 14 12.5 22 3"></polygon></svg>
        </button>` : ''}
      </div>`;
  }

  /**
   * Render: event / batter / bowler dropdowns
   */
  function filterRowHTML(withEvents) {
    if (!state.filtersOpen) return '';
    const inn = inningsOf(state.team);
    if (!inn) return '';
    const batters = inn.batting.map(b => [b.playerId, b.name]);
    const bowlers = inn.bowling.map(b => [b.playerId, b.name]);
    const select = (key, label, options) => `
      <label class="mc-select">
        <span class="visually-hidden">${label}</span>
        <select data-filter="${key}">
          ${options.map(([v, l]) => `<option value="${escapeHTML(v)}"${String(state.filters[key]) === String(v) ? ' selected' : ''}>${escapeHTML(l)}</option>`).join('')}
        </select>
      </label>`;
    return `
      <div class="mc-filter-row">
        ${withEvents ? select('event', 'Event', COMMENTARY_EVENTS.map(e => [e.key, e.label])) : ''}
        ${select('batter', 'Batter', [['all', 'ALL BATSMAN']].concat(batters))}
        ${select('bowler', 'Bowler', [['all', 'ALL BOWLING']].concat(bowlers))}
      </div>`;
  }

  /**
   * Render: Full Scorecard tab ([sheet, Partnership Chart])
   */

  function renderScorecard() {
    const inn = inningsOf(state.team);
    if (!inn) return `${teamToggleHTML()}<p class="mc-empty">${escapeHTML(team(state.team).name)} have not batted yet.</p>`;
    const batTeam = team(inn.battingTeam);
    const bowlTeam = team(inn.bowlingTeam);

    const batRows = inn.batting.length
      ? inn.batting.map(b => {
        const id = `bat-${b.playerId}`;
        const open = state.expanded === id;
        return `
            <tr class="mc-row-click${open ? ' is-open' : ''}" data-expand="${id}" tabindex="0" aria-expanded="${open ? 'true' : 'false'}">
              <th scope="row" class="mc-col-player">
                ${avatarHTML(b.playerId, b.name)}
                <span class="mc-player-text">
                  <span class="mc-player-name">${escapeHTML(b.name)}${b.isCaptain ? ' (c)' : ''}${b.isKeeper ? ' †' : ''}</span>
                  <span class="mc-dismissal${b.isOut ? '' : ' is-notout'}">${escapeHTML(b.dismissal)}</span>
                </span>
              </th>
              <td class="mc-col-tags">${chevron(open)}${handPill(b.battingHand)}</td>
              <td class="mc-strong">${b.runs}</td><td>${b.balls}</td><td>${b.dots}</td><td>${b.fours}</td><td>${b.sixes}</td><td>${escapeHTML(b.strikeRate)}</td>
            </tr>
            ${open ? `<tr class="mc-detail-row"><td colspan="8">${batterDetailHTML(inn, b)}</td></tr>` : ''}`;
      }).join('')
      : (batTeam.players || []).map(p => `
          <tr>
            <th scope="row" class="mc-col-player">
              ${avatarHTML(p.id, p.name)}
              <span class="mc-player-text">
                <span class="mc-player-name">${escapeHTML(p.name)}</span>
              </span>
            </th>
            <td class="mc-col-tags"></td>
            <td class="mc-strong">-</td><td>-</td><td>-</td><td>-</td><td>-</td><td>-</td>
          </tr>`).join('');

    const bowlRows = inn.bowling.map(b => {
      const id = `bowl-${b.playerId}`;
      const open = state.expanded === id;
      return `
            <tr class="mc-row-click${open ? ' is-open' : ''}" data-expand="${id}" tabindex="0" aria-expanded="${open ? 'true' : 'false'}">
              <th scope="row" class="mc-col-player">
                ${avatarHTML(b.playerId, b.name)}
                <span class="mc-player-text"><span class="mc-player-name">${escapeHTML(b.name)}</span></span>
              </th>
              <td class="mc-col-tags">${chevron(open)}${stylePill(b.bowlingCode)}</td>
              <td>${escapeHTML(b.overs)}</td><td>${b.maidens}</td><td>${b.runs}</td><td class="mc-strong">${b.wickets}</td><td>${escapeHTML(b.economy)}</td><td>${b.dots}</td>
            </tr>
            ${open ? `<tr class="mc-detail-row"><td colspan="8">${bowlerDetailHTML(inn, b)}</td></tr>` : ''}`;
    }).join('');

    const dnb = inn.didNotBat.length ? `
      <p class="mc-dnb"><b>Did not bat:</b> ${inn.didNotBat.map(p => escapeHTML(p.name)).join(', ')}</p>` : '';

    const subs = batTeam.substitutes.length ? `
      <div class="mc-subs">
        <ul class="mc-subs-list">
          ${batTeam.substitutes.map(p => `<li>${subTag(p.tag)}${escapeHTML(p.name)}</li>`).join('')}
        </ul>
        <ul class="mc-subs-legend" aria-label="Legend">
          ${Object.keys(SUB_TAGS).map(k => `<li>${subTag(k)}${SUB_TAGS[k].label}</li>`).join('')}
        </ul>
      </div>` : '';

    return `
      ${teamToggleHTML()}
      <div class="mc-card">
        <div class="mc-table-scroll">
          <table class="mc-score-table">
            <caption class="visually-hidden">${escapeHTML(batTeam.name)} batting. Select a batter to see their wagon wheel and bowler match-ups.</caption>
            <thead><tr>
              <th scope="col" class="mc-col-player">${iconBat('#ffffff')} Batting</th>
              <th scope="col" class="mc-col-tags"><span class="visually-hidden">Details</span></th>
              <th scope="col" title="Runs">R</th><th scope="col" title="Balls">B</th><th scope="col" title="Dot balls">0'S</th>
              <th scope="col">4'S</th><th scope="col">6'S</th><th scope="col" title="Strike rate">SR</th>
            </tr></thead>
            <tbody>${batRows || '<tr><td colspan="8" class="mc-empty">Detailed batting scorecard not available for this match.</td></tr>'}</tbody>
          </table>
        </div>
        ${dnb}
        ${inningsTotalsHTML(inn)}
        ${subs}
      </div>

      <div class="mc-card">
        <div class="mc-table-scroll">
          <table class="mc-score-table is-bowling">
            <caption class="visually-hidden">${escapeHTML(bowlTeam.name)} bowling. Select a bowler to see their over-by-over runs and batter match-ups.</caption>
            <thead><tr>
              <th scope="col" class="mc-col-player">${iconBall('#ffffff')} Bowling</th>
              <th scope="col" class="mc-col-tags"><span class="visually-hidden">Details</span></th>
              <th scope="col" title="Overs">O</th><th scope="col" title="Maidens">M</th><th scope="col" title="Runs">R</th>
              <th scope="col" title="Wickets">W</th><th scope="col" title="Economy">ECON</th><th scope="col" title="Dot balls">DOTS</th>
            </tr></thead>
            <tbody>${bowlRows || '<tr><td colspan="8" class="mc-empty">Detailed bowling scorecard not available for this match.</td></tr>'}</tbody>
          </table>
        </div>
      </div>
      ${partnershipsHTML(inn)}`;
  }
  /**
   * Render: extras, Total bar and Fall of Wickets
   */
  function inningsTotalsHTML(inn) {
    const e = inn.extras;
    return `
      <div class="mc-extras">
        <span><b>EXTRAS:</b> WD ${e.wides}, NB ${e.noBalls}, LB ${e.legByes}, B ${e.byes}, P ${e.penalty}</span>
        <b class="mc-extras-total">${e.total}</b>
      </div>
      <div class="mc-total">
        <span class="mc-total-label">Total</span>
        <span class="mc-total-pills">
          <span class="mc-pill">${inn.runs}/${inn.wickets} (${escapeHTML(inn.overs)} Overs) &nbsp;RR : ${escapeHTML(inn.runRate)}</span>
          <span class="mc-pill">4's <b>${inn.fours}</b></span>
          <span class="mc-pill">6's <b>${inn.sixes}</b></span>
        </span>
      </div>
      ${inn.fallOfWickets.length ? `
      <div class="mc-fow">
        <span class="mc-fow-label">Fall Of Wickets</span>
        <ul class="mc-fow-list">
          ${inn.fallOfWickets.map(f => `<li>${f.wicket}-${f.score} (${escapeHTML(shortName(f.playerName))}, ${escapeHTML(f.over)})</li>`).join('')}
        </ul>
      </div>` : ''}`;
  }

  /**
   * Render: batter expand (wagon wheel and record against each bowler)
   */
  function batterDetailHTML(inn, b) {
    const balls = inn.balls.filter(x => String(x.batterId) === String(b.playerId));
    const vs = groupMatchups(balls, 'bowlerId');
    return `
      <div class="mc-expand">
        ${wagonHTML(balls, { scope: 'row', hand: b.battingHand, compact: true })}
        ${matchupTableHTML(`${shortName(b.name)} (Vs) Bowlers`, vs)}
      </div>`;
  }

  /**
   * Render: bowler expand (runs per over, stats and record against each batter)
   */
  function bowlerDetailHTML(inn, b) {
    const balls = inn.balls.filter(x => String(x.bowlerId) === String(b.playerId));
    const s = ballStats(balls, true);
    const vs = groupMatchups(balls, 'batterId');
    const extras = balls.reduce((a, x) => a + (x.extras && (x.extras.type === 'wide' || x.extras.type === 'noball') ? x.extras.runs : 0), 0);
    return `
      <div class="mc-expand">
        <div class="mc-expand-chart">${bowlerOversChartHTML(balls)}</div>
        <div class="mc-expand-side">
          ${statsGridHTML([
      ['BDRY%', s.boundaryPct], ['BPB', s.ballsPerBoundary, 'Balls per boundary'], ['Dot Balls', s.dots],
      ['DB%', s.dotPct], ['Extras', extras], ['Strike Rate', s.bowlingStrikeRate, 'Balls per wicket']
    ])}
          ${matchupTableHTML(`${shortName(b.name)} (Vs) Batters`, vs)}
        </div>
      </div>`;
  }

  /**
   * Helper: balls grouped by bowler or batter -> runs, balls, 0s to 6s, wickets
   */
  function groupMatchups(balls, key) {
    const rows = new Map();
    balls.forEach(x => {
      const id = String(x[key]);
      if (!rows.has(id)) rows.set(id, { id, runs: 0, balls: 0, c0: 0, c1: 0, c2: 0, c4: 0, c6: 0, wickets: 0 });
      const r = rows.get(id);
      const legal = isLegal(x);
      r.runs += x.runs;
      if (legal) r.balls++;
      if (legal && x.runs === 0 && !x.extras && !x.wicket) r.c0++;
      if (x.runs === 1) r.c1++;
      if (x.runs === 2) r.c2++;
      if (x.runs === 4) r.c4++;
      if (x.runs === 6) r.c6++;
      if (x.wicket && x.wicket.bowlerCredited !== false && String(x.wicket.playerOutId) === String(x.batterId)) r.wickets++;
    });
    return [...rows.values()].sort((a, b) => b.balls - a.balls);
  }

  /**
   * Render: match-up table in the expanded rows
   */
  function matchupTableHTML(title, rows) {
    return `
      <div class="mc-table-scroll">
        <table class="mc-matchup-table">
          <thead><tr>
            <th scope="col" class="mc-col-name">${escapeHTML(title)}</th>
            <th scope="col" title="Runs (balls)">R(B)</th><th scope="col">0</th><th scope="col">1's</th><th scope="col">2's</th>
            <th scope="col">4's</th><th scope="col">6's</th><th scope="col" title="Wickets">W</th>
          </tr></thead>
          <tbody>${rows.map(r => {
      const p = player(r.id);
      return `<tr>
              <th scope="row" class="mc-col-name">${escapeHTML(p ? p.name : r.id)}</th>
              <td>${r.runs}<small>(${r.balls})</small></td><td>${r.c0}</td><td>${r.c1}</td><td>${r.c2}</td><td>${r.c4}</td><td>${r.c6}</td><td>${r.wickets}</td>
            </tr>`;
    }).join('')}</tbody>
        </table>
      </div>`;
  }

  /**
   * Render: bowler expand chart: runs conceded per over, wicket overs marked
   */
  function bowlerOversChartHTML(balls) {
    const overs = new Map();
    balls.forEach(x => {
      if (!overs.has(x.over)) overs.set(x.over, { over: x.over + 1, runs: 0, wickets: 0 });
      const o = overs.get(x.over);
      o.runs += x.runs + (x.extras && (x.extras.type === 'wide' || x.extras.type === 'noball') ? x.extras.runs : 0);
      if (x.wicket && x.wicket.bowlerCredited !== false) o.wickets++;
    });
    const data = [...overs.values()];
    const W = 420, H = 220, padL = 34, padB = 30, padT = 34, padR = 10;
    const max = niceMax(Math.max(5, ...data.map(d => d.runs)), 5);
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const bw = Math.min(26, plotW / Math.max(4, data.length) * 0.5);
    const step = plotW / Math.max(1, data.length);
    const y = v => padT + plotH - (v / max) * plotH;
    const ticks = [0, 1, 2, 3, 4, 5].map(i => (max / 5) * i);
    const bars = data.map((d, i) => {
      const cx = padL + step * i + step / 2;
      const label = `Over ${d.over}${d.wickets ? ` - Wicket ${d.wickets}` : ''} - Runs ${d.runs}`;
      return `<g class="mc-bar-group"><title>${label}</title>
        <rect class="mc-bar is-purple" x="${cx - bw / 2}" y="${y(d.runs)}" width="${bw}" height="${padT + plotH - y(d.runs)}" rx="2"></rect>
        ${d.wickets ? `<circle class="mc-dot is-wicket" cx="${cx}" cy="${y(d.runs) - 8}" r="5"></circle>` : ''}
        <text class="mc-axis-text" x="${cx}" y="${H - padB + 16}" text-anchor="middle">${d.over}</text></g>`;
    }).join('');
    return `
      <svg class="mc-chart mc-chart-light" viewBox="0 0 ${W} ${H}" role="img" aria-label="Runs conceded per over">
        ${ticks.map(t => `<text class="mc-axis-text" x="${padL - 8}" y="${y(t) + 4}" text-anchor="end">${round(t)}</text>`).join('')}
        <line class="mc-axis-line" x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}"></line>
        <text class="mc-axis-title" x="10" y="${padT + plotH / 2}" transform="rotate(-90 10 ${padT + plotH / 2})" text-anchor="middle">RUNS</text>
        <text class="mc-axis-title" x="${W - padR}" y="${H - 2}" text-anchor="end">OVERS</text>
        ${bars}
      </svg>`;
  }

  /**
   * Render: Partnership Chart
   */
  function partnershipsHTML(inn) {
    if (!inn.partnerships.length) return '';
    return `
      <div class="mc-card mc-partnerships">
        <h2 class="mc-card-title">Partnership Chart</h2>
        <ul class="mc-pship-list">
          ${inn.partnerships.map(p => {
      const total = Math.max(1, p.runs);
      const w1 = (p.batter1.runs / total) * 100;
      const wx = (p.extras / total) * 100;
      const w2 = (p.batter2.runs / total) * 100;
      return `
            <li class="mc-pship">
              <span class="mc-pship-bat">${escapeHTML(p.batter1.name)}<b>${p.batter1.runs} (${p.batter1.balls})</b></span>
              <span class="mc-pship-mid">
                <span class="mc-pship-head">${ordinal(p.wicket)} Wkt Partnership - ${p.runs} (${p.balls})</span>
                <span class="mc-pship-bar" role="img" aria-label="${escapeHTML(p.batter1.name)} ${p.batter1.runs}, extras ${p.extras}, ${escapeHTML(p.batter2.name)} ${p.batter2.runs}">
                  <span class="is-a" style="width:${w1}%"></span><span class="is-x" style="width:${wx}%"></span><span class="is-b" style="width:${w2}%"></span>
                </span>
                <span class="mc-pship-extras">Extras - ${p.extras}</span>
              </span>
              <span class="mc-pship-bat is-right">${escapeHTML(p.batter2.name)}<b>${p.batter2.runs} (${p.batter2.balls})</b></span>
            </li>`;
    }).join('')}
        </ul>
      </div>`;
  }

  /**
   * Render: Commentary tab (newest over first, filters, See More)
   */
  function renderCommentary() {
    const inn = inningsOf(state.team);
    if (!inn) return `${teamToggleHTML()}${teamBarHTML(false)}<p class="mc-empty">No commentary yet.</p>`;

    const f = state.filters;
    const matches = x => {
      if (f.batter !== 'all' && String(x.batterId) !== String(f.batter)) return false;
      if (f.bowler !== 'all' && String(x.bowlerId) !== String(f.bowler)) return false;
      if (f.event === 'boundaries') return x.runs === 4 || x.runs === 6;
      if (f.event === 'fours') return x.runs === 4;
      if (f.event === 'sixes') return x.runs === 6;
      if (f.event === 'wickets') return !!x.wicket;
      if (f.event === 'extras') return !!x.extras;
      return true;
    };

    // Group by over (latest first), keep the over's full ball strip for the header
    const overs = [];
    inn.balls.forEach(x => {
      let o = overs[overs.length - 1];
      if (!o || o.over !== x.over) overs.push(o = { over: x.over, balls: [] });
      o.balls.push(x);
    });
    overs.reverse();

    const filtered = overs.map(o => ({ over: o.over, all: o.balls, shown: o.balls.filter(matches).reverse() })).filter(o => o.shown.length);
    const visible = filtered.slice(0, state.commentaryOvers);

    const groups = visible.map(o => {
      const end = o.all[o.all.length - 1];
      const legal = inn.balls.filter(x => x.over <= o.over && isLegal(x)).length;
      const runs = parseInt(String(end.score).split('/')[0], 10) || 0;
      const rr = legal ? (runs * 6 / legal).toFixed(2) : '0.00';
      const legalInOver = o.all.filter(isLegal).length;
      const oversText = legalInOver >= 6 ? `${o.over + 1}` : `${o.over}.${legalInOver}`;
      return `
        <section class="mc-over" aria-label="Over ${o.over + 1}">
          <header class="mc-over-head">
            <span class="mc-over-score">${escapeHTML(end.score)} <small>(${rr})</small> <small>${oversText} Overs</small></span>
            <span class="mc-over-chips" aria-label="Balls in this over">${o.all.map(ballChip).join('')}</span>
          </header>
          <ul class="mc-over-balls">
            ${o.shown.map(x => `
              <li class="mc-ball${x.wicket ? ' is-wicket' : ''}">
                ${ballChip(x)}
                <span class="mc-ball-no">${escapeHTML(x.label)}</span>
                <span class="mc-ball-text">${escapeHTML(x.commentary || '')}</span>
              </li>`).join('')}
          </ul>
        </section>`;
    }).join('');

    return `
      ${teamToggleHTML()}
      ${teamBarHTML(true)}
      ${filterRowHTML(true)}
      <div class="mc-commentary">
        ${groups || '<p class="mc-empty">No balls match these filters.</p>'}
      </div>
      ${filtered.length > visible.length ? '<div class="mc-see-more-wrap"><button type="button" class="mc-see-more">See More</button></div>' : ''}`;
  }

  /**
   * Render: one ball chip (0, 4, W, 2wd ...)
   */
  function ballChip(x) {
    let text = String(x.runs);
    let cls = `is-${x.runs}`;
    if (x.extras) {
      const code = { wide: 'wd', noball: 'nb', legbye: 'lb', bye: 'b', penalty: 'p' }[x.extras.type] || '';
      const total = x.runs + x.extras.runs;
      text = `${total > 1 ? total : ''}${code}`;
      cls = 'is-extra';
    }
    if (x.wicket) { text = 'W'; cls = 'is-w'; }
    return `<span class="mc-chip ${cls}" title="${escapeHTML(x.label)}">${escapeHTML(text)}</span>`;
  }

  /**
   * Render: Wagon Wheel tab
   */
  function renderWagonPanel() {
    const inn = inningsOf(state.team);
    if (!inn) return `${teamToggleHTML()}${teamBarHTML(false)}<p class="mc-empty">No shots yet.</p>`;
    const f = state.filters;
    const balls = inn.balls.filter(x =>
      (f.batter === 'all' || String(x.batterId) === String(f.batter)) &&
      (f.bowler === 'all' || String(x.bowlerId) === String(f.bowler)));
    const batter = f.batter !== 'all' ? player(f.batter) : null;
    return `
      ${teamToggleHTML()}
      ${teamBarHTML(true)}
      ${filterRowHTML(false)}
      <div class="mc-wagon-panel">
        ${wagonHTML(balls, { scope: 'panel', hand: batter ? batter.battingHand : '', runs: state.wagonRuns, side: state.wagonSide })}
      </div>`;
  }

  /**
   * Render: one wagon wheel block: field, side toggle, stats and run filter chips.
   * scope 'panel' keeps its filters in state; scope 'row' (scorecard expand) keeps them on the element.
   */
  function wagonHTML(balls, opts) {
    const runs = opts.runs || 'all';
    const side = opts.side || '';
    const sides = { off: 0, on: 0 };
    balls.forEach(x => {
      if (!x.shot || !x.runs) return;
      sides[shotSide(x)] += x.runs;
    });
    const s = ballStats(balls, false);
    const counts = runCounts(balls);

    const wrapAttrs = `class="mc-wagon${opts.compact ? ' is-compact' : ''}" data-scope="${opts.scope}" data-wrun="${runs}" data-wside="${side}"`;
    const html = `
      <div ${wrapAttrs}>
        <div class="mc-wagon-field">${fieldSVG(balls, runs, side)}</div>
        <div class="mc-wagon-side">
          <div class="mc-side-toggle" role="group" aria-label="Filter by side">
            <button type="button" data-side="off" class="${side === 'off' ? 'active' : ''}" aria-pressed="${side === 'off'}">OFF SIDE RUNS - ${sides.off}</button>
            <button type="button" data-side="on" class="${side === 'on' ? 'active' : ''}" aria-pressed="${side === 'on'}">ON SIDE RUNS - ${sides.on}</button>
          </div>
          ${statsGridHTML([
      ['BDRY%', s.boundaryPct, 'Share of runs from boundaries'], ['BDRY Frequency', s.ballsPerBoundary, 'Balls per boundary'], ['Dot Balls', s.dots],
      ['DB%', s.dotPct, 'Dot ball percentage'], ['DB Frequency', s.ballsPerDot, 'Balls per dot ball'], ['Strike Rate', s.strikeRate]
    ])}
          <div class="mc-run-chips" role="group" aria-label="Filter shots by runs">
            ${RUN_BUCKETS.map(bk => {
      const count = counts[bk.key] || 0;
      return `
              <button type="button" class="mc-run-chip is-${bk.key}${runs === bk.key ? ' active' : ''}" data-runs="${bk.key}" aria-pressed="${runs === bk.key}" aria-label="${bk.label}${bk.key === 'all' ? '' : ` ${count}`}">
                <span class="mc-chip-label">${escapeHTML(bk.label)}</span>${bk.key === 'all' ? '' : ` <b class="mc-chip-count">${count}</b>`}
              </button>`;
    }).join('')}
          </div>
        </div>
      </div>`;
    return html;
  }

  /**
   * Re-draw a scorecard-row wagon wheel after its own chip/side click (no full re-render)
   */
  function refreshWagon(wrap) {
    const row = wrap.closest('.mc-detail-row');
    const prev = row && row.previousElementSibling;
    if (!prev) return;
    const id = prev.dataset.expand.replace('bat-', '');
    const inn = inningsOf(state.team);
    const balls = inn.balls.filter(x => String(x.batterId) === id);
    const p = inn.batting.find(b => String(b.playerId) === id);
    wrap.outerHTML = wagonHTML(balls, { scope: 'row', hand: p ? p.battingHand : '', compact: true, runs: wrap.dataset.wrun, side: wrap.dataset.wside });
  }

  /**
   * Helper: "off" or "on" side for a shot, by batting hand
   */
  function shotSide(x) {
    const p = player(x.batterId);
    const left = p && p.battingHand === 'LHB';
    const a = ((Number(x.shot.angle) % 360) + 360) % 360;
    const rightHalf = a > 0 && a < 180;
    return (rightHalf !== left) ? 'off' : 'on';
  }

  /**
   * Helper: run filter key for a ball ("0" to "6", "w")
   */
  function runBucket(x) {
    if (x.wicket) return 'w';
    return String(x.runs);
  }

  /**
   * Helper: number of balls per run filter key (wides left out)
   */
  function runCounts(balls) {
    const c = {};
    balls.forEach(x => {
      if (x.extras && (x.extras.type === 'wide')) return;
      const k = runBucket(x);
      c[k] = (c[k] || 0) + 1;
    });
    return c;
  }

  /**
   * Render: the field and shot lines. Angles: degrees clockwise from straight down the ground (bowler at the top),
   * viewed from behind the striker. distance: 1 = boundary rope.
   */
  function fieldSVG(balls, runs, side) {
    const R = 100;
    const shots = balls.filter(x => x.shot && (runs === 'all' || runBucket(x) === runs) && (!side || (x.runs && shotSide(x) === side)));
    const lines = shots.map(x => {
      const a = (Number(x.shot.angle) || 0) * Math.PI / 180;
      const d = Math.min(1.1, Number(x.shot.distance) || 0) * R;
      const px = Math.sin(a) * d;
      const py = -Math.cos(a) * d;
      return `<line class="mc-shot is-${runBucket(x)}" x1="0" y1="2" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}"><title>${escapeHTML(x.label)}: ${escapeHTML(x.commentary || '')}</title></line>`;
    }).join('');
    const spokes = [0, 45, 90, 135].map(d => {
      const a = d * Math.PI / 180;
      return `<line class="mc-field-spoke" x1="${(Math.sin(a) * R).toFixed(1)}" y1="${(-Math.cos(a) * R).toFixed(1)}" x2="${(-Math.sin(a) * R).toFixed(1)}" y2="${(Math.cos(a) * R).toFixed(1)}"></line>`;
    }).join('');
    return `
      <svg class="mc-field" viewBox="-122 -122 244 244" role="img" aria-label="Wagon wheel: ${shots.length} shots shown">
        <circle class="mc-field-ring" r="121"></circle>
        <circle class="mc-field-outer" r="${R}"></circle>
        <ellipse class="mc-field-inner" rx="${R * 0.48}" ry="${R * 0.58}"></ellipse>
        ${spokes}
        <rect class="mc-field-pitch" x="-3.5" y="-16" width="7" height="32" rx="1"></rect>
        ${lines}
      </svg>`;
  }

  /**
   * Helper: BDRY%, frequencies, dot balls and strike rates for a set of balls
   */
  function ballStats(balls, forBowler) {
    let legal = 0, dots = 0, fours = 0, sixes = 0, runs = 0, wickets = 0, conceded = 0;
    balls.forEach(x => {
      const isL = isLegal(x);
      if (isL) legal++;
      if (isL && x.runs === 0 && !x.extras) dots++;
      if (x.runs === 4) fours++;
      if (x.runs === 6) sixes++;
      runs += x.runs;
      conceded += x.runs + (x.extras && (x.extras.type === 'wide' || x.extras.type === 'noball') ? x.extras.runs : 0);
      if (x.wicket && x.wicket.bowlerCredited !== false) wickets++;
    });
    const boundaries = fours + sixes;
    const total = forBowler ? conceded : runs;
    return {
      dots,
      boundaryPct: total ? ((fours * 4 + sixes * 6) * 100 / total).toFixed(2) : '0.00',
      ballsPerBoundary: boundaries ? (legal / boundaries).toFixed(2) : '0',
      dotPct: legal ? (dots * 100 / legal).toFixed(2) : '0.00',
      ballsPerDot: dots ? (legal / dots).toFixed(2) : '0.00',
      strikeRate: legal ? (runs * 100 / legal).toFixed(2) : '0.00',
      bowlingStrikeRate: wickets ? (legal / wickets).toFixed(2) : '-'
    };
  }

  /**
   * Render: label / value grid
   */
  function statsGridHTML(items) {
    return `
      <dl class="mc-stats">
        ${items.map(([label, value, title]) => `
          <div class="mc-stat"${title ? ` title="${escapeHTML(title)}"` : ''}>
            <dt>${escapeHTML(label)}</dt>
            <dd>${escapeHTML(value)}</dd>
          </div>`).join('')}
      </dl>`;
  }

  /**
   * Render: Teams tab (playing XI, then substitutes)
   */
  function renderTeams() {
    const t = team(state.team);
    const abbr = teamSquadAbbr(t.code || state.team);
    const cardBg = abbr ? `/assets/squad/${abbr}-squads-bg.png` : '/assets/match-center/card-bg.png';
    const nameBg = abbr ? `/assets/squad/${abbr}-name-bg.png` : '';

    const cardStyle = `background-image: url('${cardBg}'); background-size: cover;`;
    const nameStyle = nameBg
      ? `background-image: url('${nameBg}'); background-size: cover; box-shadow: none;`
      : '';

    const card = p => {
      const displayRole = p.isKeeper
        ? 'wicketkeeper'
        : (p.role === 'wicketkeeper' ? 'allrounder' : p.role);

      return `
      <li class="mc-player-card" style="${cardStyle}" data-team="${escapeHTML(abbr)}">
        <span class="mc-player-photo">
          <img src="${escapeHTML(p.image || AVATAR_PLACEHOLDER)}" alt="${escapeHTML(p.name)}" loading="lazy" data-fallback="${AVATAR_PLACEHOLDER}">
          <span class="mc-role-icon" title="${escapeHTML(ROLE_LABELS[displayRole] || '')}">${roleIcon(displayRole)}<span class="visually-hidden">${escapeHTML(ROLE_LABELS[displayRole] || '')}</span></span>
          ${p.isCaptain ? '<span class="mc-cap-tag" title="Captain">C</span>' : ''}
          ${p.tag && SUB_TAGS[p.tag] ? `<span class="mc-cap-tag is-sub" title="${SUB_TAGS[p.tag].label}">${SUB_TAGS[p.tag].code}</span>` : ''}
        </span>
        <span class="mc-player-card-name"${nameStyle ? ` style="${nameStyle}"` : ''}>${escapeHTML(p.name)}</span>
      </li>`;
    };
    return `
      ${teamToggleHTML()}
      ${teamBarHTML(false)}
      <div class="mc-card">
        <h2 class="visually-hidden">${escapeHTML(t.name)} playing XI</h2>
        <ul class="mc-player-grid">${t.players.map(card).join('')}</ul>
        ${t.substitutes.length ? `
          <h3 class="mc-subhead">Substitutes</h3>
          <ul class="mc-player-grid">${t.substitutes.map(card).join('')}</ul>` : ''}
      </div>`;
  }

  /**
   * Render: Manhattan & Worm tab
   */
  function renderCharts() {
    const series = state.data.innings
      .filter(inn => (inn.number || 1) <= 2)
      .map((inn, i) => ({ code: inn.battingTeam, name: team(inn.battingTeam).name, cls: i === 0 ? 'is-a' : 'is-b', inn }));
    if (!series.length) return '<p class="mc-empty">Charts appear once the first over is bowled.</p>';
    return `
      <div class="mc-card">
        ${chartBlockHTML('Manhattan', series, manhattanSVG(series))}
        ${chartBlockHTML('Worm', series, wormSVG(series))}
      </div>`;
  }

  /**
   * Render: chart card with title and legend
   */
  function chartBlockHTML(title, series, svg) {
    return `
      <figure class="mc-chart-block">
        <figcaption class="mc-chart-head">
          <span class="mc-chart-title">${title}</span>
          <span class="mc-legend">${series.map(s => `<span class="mc-legend-item ${s.cls}"><i aria-hidden="true"></i>${escapeHTML(s.name)}</span>`).join('')}</span>
        </figcaption>
        <div class="mc-chart-scroll">${svg}</div>
      </figure>`;
  }

  /**
   * Helper: grid lines and axes shared by both charts
   */
  function chartFrame(maxY, maxX, W, H, pad) {
    const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    const x = v => pad.l + (v / maxX) * plotW;
    const y = v => pad.t + plotH - (v / maxY) * plotH;
    const yTicks = [];
    const stepY = maxY / 5;
    for (let v = 0; v <= maxY + 0.001; v += stepY) yTicks.push(v);
    const grid = yTicks.map(v => `
      <line class="mc-grid-line" x1="${pad.l}" y1="${y(v)}" x2="${W - pad.r}" y2="${y(v)}"></line>
      <text class="mc-axis-text" x="${pad.l - 10}" y="${y(v) + 4}" text-anchor="end">${round(v)}</text>`).join('');
    const axes = `
      <line class="mc-axis-line" x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + plotH}"></line>
      <line class="mc-axis-line" x1="${pad.l}" y1="${pad.t + plotH}" x2="${W - pad.r}" y2="${pad.t + plotH}"></line>
      <text class="mc-axis-title" x="18" y="${pad.t + plotH / 2}" transform="rotate(-90 18 ${pad.t + plotH / 2})" text-anchor="middle">Runs</text>
      <text class="mc-axis-title" x="${W - pad.r}" y="${H - 6}" text-anchor="end">Overs</text>`;
    return { x, y, plotW, plotH, grid, axes };
  }

  /**
   * Render: Manhattan (runs per over, both innings)
   */
  function manhattanSVG(series) {
    const W = 1180, H = 500, pad = { l: 56, r: 20, t: 20, b: 52 };
    const maxOvers = Math.max(20, ...series.map(s => s.inn.maxOvers || 0));
    const maxRuns = niceMax(Math.max(10, ...series.flatMap(s => s.inn.overByOver.map(o => o.runs))), 5);
    const f = chartFrame(maxRuns, maxOvers, W, H, pad);
    const slot = f.plotW / maxOvers;
    const bw = Math.min(19, slot / (series.length + 1));
    let bars = '';
    for (let o = 1; o <= maxOvers; o++) {
      const left = pad.l + slot * (o - 1) + (slot - bw * series.length) / 2;
      series.forEach((s, i) => {
        const d = s.inn.overByOver.find(v => v.over === o);
        if (!d) return;
        const bx = left + i * bw;
        bars += `<g><title>${escapeHTML(s.name)} - Over ${o}: ${d.runs} runs${d.wickets ? `, ${d.wickets} wicket${d.wickets > 1 ? 's' : ''}` : ''}</title>
          <rect class="mc-bar ${s.cls}" x="${bx.toFixed(1)}" y="${f.y(d.runs).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${(pad.t + f.plotH - f.y(d.runs)).toFixed(1)}"></rect>
          ${Array.from({ length: d.wickets }, (_, k) => `<circle class="mc-dot ${s.cls}" cx="${(bx + (bw - 2) / 2).toFixed(1)}" cy="${(f.y(d.runs) - 7 - k * 11).toFixed(1)}" r="4.5"></circle>`).join('')}
        </g>`;
      });
      bars += `<text class="mc-axis-text" x="${(pad.l + slot * (o - 0.5)).toFixed(1)}" y="${pad.t + f.plotH + 20}" text-anchor="middle">${o}</text>`;
    }
    return `<svg class="mc-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Manhattan: runs per over for each team">${f.grid}${f.axes}${bars}</svg>`;
  }

  /**
   * Render: Worm (cumulative runs, wicket dots)
   */
  function wormSVG(series) {
    const W = 1180, H = 500, pad = { l: 56, r: 20, t: 20, b: 52 };
    const maxOvers = Math.max(20, ...series.map(s => s.inn.maxOvers || 0));
    const maxRuns = niceMax(Math.max(50, ...series.map(s => s.inn.runs)), 5);
    const f = chartFrame(maxRuns, maxOvers, W, H, pad);
    let xLabels = '';
    for (let o = 1; o <= maxOvers; o++) xLabels += `<text class="mc-axis-text" x="${f.x(o).toFixed(1)}" y="${pad.t + f.plotH + 20}" text-anchor="middle">${o}</text>`;
    const paths = series.map(s => {
      const pts = [[0, 0]].concat(s.inn.overByOver.map(o => [o.over, o.total]));
      const d = pts.map(([o, r], i) => `${i ? 'L' : 'M'}${f.x(o).toFixed(1)} ${f.y(r).toFixed(1)}`).join(' ');
      const wk = s.inn.overByOver.filter(o => o.wickets).map(o => `
        <circle class="mc-dot ${s.cls}" cx="${f.x(o.over).toFixed(1)}" cy="${f.y(o.total).toFixed(1)}" r="6"><title>${escapeHTML(s.name)} - Over ${o.over}: ${o.total}/${o.wicketsTotal}</title></circle>`).join('');
      return `<path class="mc-worm ${s.cls}" d="${d}"></path>${wk}`;
    }).join('');
    return `<svg class="mc-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Worm: cumulative runs by over, dots mark wickets">${f.grid}${f.axes}${xLabels}${paths}</svg>`;
  }

  /**
   * Render: Match Info tab
   */
  function renderInfo() {
    const m = state.data.match;
    const [a, b] = state.data.teams;
    const official = o => o ? `${flagHTML(o.country)}${escapeHTML(o.name)}` : '-';
    const pom = m.playerOfTheMatch;
    const rows = [
      ['Match', escapeHTML(m.matchNumber || '-')],
      ['Venue', escapeHTML(m.venue || '-')],
      ['Season', escapeHTML(m.season || '-')],
      ['Match Date', escapeHTML(`${formatDate(m.date)}${m.time ? `, ${m.time}${m.timezone ? ' ' + m.timezone : ''}` : ''}`)],
      ['Match Name', a && b ? escapeHTML(`${a.name} v ${b.name}`) : '-'],
      ['Tournament', escapeHTML(m.tournament || '-')],
      ['Toss', escapeHTML(m.toss || '-')],
      ['On Field Umpires', (m.onFieldUmpires || []).length ? `<span class="mc-info-people">${m.onFieldUmpires.map(o => `<span>${official(o)}</span>`).join('')}</span>` : '-'],
      ['Third Umpire', official(m.thirdUmpire)],
      ['Match Referee', official(m.matchReferee)],
      ['Player Of The Match', pom ? `${escapeHTML(pom.name)}${pom.team ? ` <span class="mc-info-dim">(${escapeHTML(team(teamCode(pom.team)).name)})</span>` : ''}${pom.text ? ` <span class="mc-info-dim">${escapeHTML(pom.text)}</span>` : ''}` : '-']
    ];
    return `
      <div class="mc-card mc-info">
        <h2 class="mc-info-title">Match Information</h2>
        <dl class="mc-info-list">
          ${rows.map(([k, v]) => `<div class="mc-info-row"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}
        </dl>
      </div>`;
  }

  /**
   * Helper: true unless the ball is a wide or no-ball
   */
  function isLegal(x) {
    return !x.extras || (x.extras.type !== 'wide' && x.extras.type !== 'noball');
  }

  /**
   * Render: team logo (team code when there is no logo)
   */
  function logoHTML(t, cls) {
    if (!t.logo) return `<span class="${cls} is-text" aria-hidden="true">${escapeHTML(t.code)}</span>`;
    return `<img class="${cls}" src="${escapeHTML(t.logo)}" alt="${escapeHTML(t.name)} logo" width="120" height="120">`;
  }

  /**
   * Render: player photo (placeholder when missing)
   */
  function avatarHTML(id, name) {
    const p = player(id);
    const src = p && p.image ? p.image : AVATAR_PLACEHOLDER;
    return `<img class="mc-avatar" src="${escapeHTML(src)}" alt="" loading="lazy" width="36" height="36" data-fallback="${AVATAR_PLACEHOLDER}" title="${escapeHTML(name)}">`;
  }

  /**
   * Render: flag from assets/flags/<country>.png (removed if missing)
   */
  function flagHTML(country) {
    if (!country) return '';
    return `<img class="mc-flag" src="/assets/flags/${encodeURIComponent(String(country).toLowerCase())}.png" alt="${escapeHTML(country)}" width="22" height="15" loading="lazy" onerror="this.remove()">`;
  }

  /**
   * Render: RHB / LHB tag
   */
  function handPill(hand) {
    return hand ? `<span class="mc-tag is-hand">${escapeHTML(hand)}</span>` : '';
  }

  /**
   * Render: bowling style tag (e.g. RAOB); left-arm styles get their own colour
   */
  function stylePill(code) {
    return code ? `<span class="mc-tag is-style${/^L/i.test(code) ? ' is-left-arm' : ''}">${escapeHTML(code)}</span>` : '';
  }

  /**
   * Render: IP / RP / CS substitute tag
   */
  function subTag(tag) {
    const t = SUB_TAGS[tag];
    return t ? `<span class="mc-sub-tag is-${tag}" title="${t.label}">${t.code}</span>` : '<span class="mc-sub-tag is-none" aria-hidden="true"></span>';
  }

  /**
   * Render: expand icon on scorecard rows
   */
  function chevron(open) {
    return '<img class="mc-th-icon" src="/assets/match-center/WW-Purple.svg" width="26" height="26" alt="" aria-hidden="true" />';
  }

  /**
   * SVG Icon: Manhattan & Worm (assets/match-center/Manhattan.svg)
   */
  function iconManhattan(color = '#ffffff', cls = '') {
    const c = color || '#ffffff';
    const k = cls ? ` class="${cls}"` : '';
    return `<svg${k} width="26" height="25" viewBox="0 0 26 25" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M1.27246 24.5763V19.9133C1.27246 19.447 1.65398 19.0654 2.12028 19.0654H5.51158C5.97788 19.0654 6.35941 19.447 6.35941 19.9133V24.5763H1.27246Z" fill="${c}"/><path d="M10.1748 24.5758V14.8259C10.1748 14.3595 10.5563 13.978 11.0226 13.978H14.4139C14.8802 13.978 15.2617 14.3595 15.2617 14.8259V24.5758H10.1748Z" fill="${c}"/><path d="M19.0767 24.5761V3.80437C19.0767 3.33806 19.4582 2.95654 19.9245 2.95654H23.3158C23.7821 2.95654 24.1636 3.33806 24.1636 3.80437V24.5761H19.0767Z" fill="${c}"/><path d="M3.39217 15.25C3.13783 15.25 2.96826 15.0804 2.96826 14.8261C2.96826 14.6989 3.05304 14.5293 3.18022 14.487L12.4215 8.59457L18.7378 0.158727C18.865 -0.010838 19.1617 -0.0532292 19.3313 0.0739444C19.5008 0.201118 19.5432 0.497856 19.416 0.667421L13.0574 9.14566C13.015 9.18805 12.9726 9.23044 12.9302 9.23044L3.60413 15.1652C3.56174 15.2076 3.47696 15.25 3.39217 15.25Z" fill="${c}"/><path d="M25.0108 25.0002H0.423912C0.169565 25.0002 0 24.8306 0 24.5763C0 24.3219 0.169565 24.1523 0.423912 24.1523H25.0108C25.2652 24.1523 25.4347 24.3219 25.4347 24.5763C25.4347 24.8306 25.2652 25.0002 25.0108 25.0002Z" fill="${c}"/></svg>`;
  }

  /**
   * SVG Icon: Match Info (assets/match-center/Match-info.svg)
   */
  function iconMatchInfo(color = '#ffffff', cls = '') {
    const c = color || '#ffffff';
    const k = cls ? ` class="${cls}"` : '';
    return `<svg${k} width="25" height="25" viewBox="0 0 25 25" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M12.0562 10.8784C11.162 10.8784 10.4346 11.6059 10.4346 12.5V18.0136C10.4346 18.9077 11.162 19.6352 12.0562 19.6352C12.9504 19.6352 13.6778 18.9077 13.6778 18.0136V12.5C13.6778 11.6059 12.9504 10.8784 12.0562 10.8784Z" fill="${c}"/><path d="M12.0562 5.36475C11.162 5.36475 10.4346 6.09221 10.4346 6.98637C10.4346 7.88053 11.162 8.60799 12.0562 8.60799C12.9504 8.60799 13.6778 7.88053 13.6778 6.98637C13.6778 6.09221 12.9504 5.36475 12.0562 5.36475Z" fill="${c}"/><path d="M12.5 0.5C19.1168 0.5 24.5 5.8832 24.5 12.5C24.5 19.1169 19.1168 24.5 12.5 24.5H1.7973C1.66614 24.5 1.54782 24.421 1.49761 24.2998C1.44747 24.1786 1.47517 24.0391 1.56793 23.9464L4.27635 21.238C1.87195 18.9737 0.5 15.8088 0.5 12.5C0.5 5.8832 5.88314 0.5 12.5 0.5Z" stroke="${c}"/></svg>`;
  }

  /**
   * SVG Icon: All-Rounder (assets/match-center/role-allrounder.svg)
   */
  function iconAllrounder(color = '#ffffff', cls = '') {
    const c = color || '#ffffff';
    const k = cls ? ` class="${cls}"` : '';
    return `<svg${k} width="33" height="32" viewBox="0 0 33 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M23.0358 14.7336C21.9154 14.3899 20.8822 13.809 20.0062 13.0304L7.01361 26.028C6.7335 26.3067 6.53694 26.6582 6.44619 27.0428C6.35543 27.4274 6.37409 27.8297 6.50006 28.2042L7.26816 30.5097L23.0358 14.7336Z" fill="${c}"/><path d="M28.8597 1.02544V1.34961L30.8973 3.38657H31.2298L32.2458 2.36837L29.8824 0L28.8597 1.02544Z" fill="${c}"/><path d="M21.9927 8.6815L28.2998 2.37277L29.8754 3.94877L23.5683 10.2575L21.9927 8.6815Z" fill="${c}"/><path d="M23.2508 13.639C22.826 12.8957 22.7113 12.0149 22.9316 11.1875L21.0629 9.31665C20.2359 9.53674 19.3555 9.42247 18.612 8.99852C18.9639 10.0832 19.5732 11.0666 20.3878 11.8645C21.1848 12.6786 22.1672 13.2875 23.2508 13.639Z" fill="${c}"/><path d="M6.32225 31.2063L5.44108 28.5621C5.26451 28.0359 5.22615 27.4732 5.32968 26.928C4.78457 27.0316 4.222 26.9932 3.69599 26.8166L1.04021 25.9307C1.04021 26.4321 1.40003 27.4968 3.08162 29.1755C4.74148 30.8364 5.79923 31.2091 6.32225 31.2063Z" fill="${c}"/><path d="M6.22182 25.2448L19.2172 12.2455C18.4341 11.3734 17.8521 10.3399 17.5122 9.21799L1.7452 24.9913L4.04673 25.7585C4.42109 25.8844 4.8232 25.903 5.20758 25.8122C5.59196 25.7215 5.94328 25.5249 6.22182 25.2448Z" fill="${c}"/><path d="M2.60051 18.8773C3.86675 18.8773 4.92906 17.9905 5.20101 16.8056H0C0.271955 17.9905 1.33426 18.8773 2.60051 18.8773Z" fill="${c}"/><path d="M2.60051 13.5296C1.33426 13.5296 0.271955 14.4163 0 15.6013H5.20105C4.9291 14.4163 3.86675 13.5296 2.60051 13.5296Z" fill="${c}"/></svg>`;
  }

  /**
   * SVG Icon: Batter / Bat (assets/match-center/role-batter.svg)
   */
  function iconBatter(color = '#ffffff', cls = '') {
    const c = color || '#ffffff';
    const k = cls ? ` class="${cls}"` : '';
    return `<svg${k} width="31" height="30" viewBox="0 0 31 30" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M21.6839 14.0527C20.5794 13.7248 19.5608 13.1706 18.6973 12.4279L5.88877 24.8277C5.61262 25.0935 5.41885 25.4289 5.32938 25.7958C5.23991 26.1627 5.2583 26.5465 5.38249 26.9038L6.13971 29.1032L21.6839 14.0527Z" fill="${c}"/><path d="M27.4254 0.978276V1.28754L29.434 3.23081H29.7618L30.7634 2.25944L28.4335 0L27.4254 0.978276Z" fill="${c}"/><path d="M20.6557 8.28007L26.8734 2.2615L28.4267 3.76502L22.2089 9.78358L20.6557 8.28007Z" fill="${c}"/><path d="M21.8959 13.0095C21.4771 12.3004 21.364 11.46 21.5812 10.6708L19.739 8.88593C18.9237 9.0959 18.0558 8.98688 17.3229 8.58243C17.6698 9.61726 18.2704 10.5554 19.0734 11.3166C19.8592 12.0932 20.8276 12.6741 21.8959 13.0095Z" fill="${c}"/><path d="M5.2072 29.7724L4.33851 27.2498C4.16445 26.7479 4.12663 26.211 4.22869 25.6908C3.69131 25.7897 3.1367 25.7531 2.61815 25.5845L0 24.7394C0 25.2178 0.354725 26.2335 2.01249 27.835C3.64883 29.4195 4.69159 29.775 5.2072 29.7724Z" fill="${c}"/><path d="M5.10819 24.0815L17.9195 11.68C17.1475 10.848 16.5737 9.86203 16.2386 8.79176L0.694998 23.8396L2.96392 24.5715C3.33298 24.6916 3.72939 24.7094 4.10832 24.6228C4.48726 24.5362 4.8336 24.3487 5.10819 24.0815Z" fill="${c}"/></svg>`;
  }

  /**
   * SVG Icon: Bowler / Ball (assets/match-center/role-bowler.svg)
   */
  function iconBowler(color = '#ffffff', cls = '') {
    const c = color || '#ffffff';
    const k = cls ? ` class="${cls}"` : '';
    return `<svg${k} width="28" height="28" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M13.6998 27.3997C11.3459 27.3997 8.99191 26.8111 6.90544 25.5804C6.47745 25.3664 6.04945 25.0989 5.67496 24.7778L24.7742 5.67579C25.7907 7.01347 26.4862 8.51167 26.9142 10.1169C27.8771 13.6484 27.3956 17.3403 25.5767 20.4973C23.7577 23.7077 20.8152 25.955 17.2843 26.9181C16.1073 27.2392 14.8768 27.3997 13.6998 27.3997ZM4.33748 8.93973C4.28398 8.93973 4.23048 8.93973 4.17698 8.88622C4.01648 8.83271 3.90948 8.61869 4.01648 8.40466C4.01648 8.40466 4.39098 7.49504 5.24696 6.53191C6.37045 5.24774 7.81493 4.49864 9.3664 4.28461C9.5804 4.2311 9.7944 4.39162 9.7944 4.60565C9.8479 4.81968 9.6874 4.9802 9.4734 5.03371C8.08242 5.19423 6.85194 5.88982 5.83545 7.01347C5.03297 7.86959 4.71197 8.67219 4.71197 8.7257C4.60497 8.83271 4.49797 8.93973 4.33748 8.93973ZM4.06998 19.4271C3.96298 19.4271 3.85598 19.3736 3.80248 19.3201C3.64199 19.1596 3.64199 18.9456 3.80248 18.785L5.35396 17.2333C5.51446 17.0728 5.72846 17.0728 5.88895 17.2333C6.04945 17.3939 6.04945 17.6079 5.88895 17.7684L4.33748 19.3201C4.28398 19.3736 4.17698 19.4271 4.06998 19.4271ZM7.44043 16.0562C7.33343 16.0562 7.22644 16.0027 7.17294 15.9492C7.01244 15.7886 7.01244 15.5746 7.17294 15.4141L8.72441 13.9159C8.88491 13.7554 9.09891 13.7554 9.25941 13.9159C9.4199 14.0764 9.4199 14.2904 9.25941 14.451L7.70793 15.9492C7.65443 16.0027 7.54743 16.0562 7.44043 16.0562ZM10.8109 12.7387C10.7039 12.7387 10.5969 12.6852 10.5434 12.6317C10.3829 12.4712 10.3829 12.2572 10.5434 12.0966L12.0949 10.5449C12.2554 10.3844 12.4694 10.3844 12.6299 10.5449C12.7904 10.7055 12.7904 10.9195 12.6299 11.08L11.0784 12.6317C11.0249 12.6852 10.9179 12.7387 10.8109 12.7387ZM14.1813 9.36778C14.0743 9.36778 14.0208 9.31428 13.9138 9.26077C13.7533 9.10025 13.7533 8.88622 13.9138 8.7257L15.4118 7.17399C15.5723 7.01347 15.7863 7.01347 15.9468 7.17399C16.1073 7.33451 16.1073 7.54854 15.9468 7.70906L14.4488 9.26077C14.3953 9.31428 14.2883 9.36778 14.1813 9.36778ZM17.4983 5.99684C17.3913 5.99684 17.2843 5.94333 17.2308 5.88982C17.0703 5.7293 17.0703 5.51527 17.2308 5.35475L18.7823 3.80304C18.9428 3.64252 19.1568 3.64252 19.3173 3.80304C19.4778 3.96357 19.4778 4.17759 19.3173 4.33812L17.7658 5.88982C17.7123 5.94333 17.6053 5.99684 17.4983 5.99684ZM8.34992 23.7077C8.24292 23.7077 8.13592 23.6542 8.08242 23.6007C7.92193 23.4402 7.92193 23.2261 8.08242 23.0656L9.6339 21.5139C9.7944 21.3534 10.0084 21.3534 10.1689 21.5139C10.3294 21.6744 10.3294 21.8885 10.1689 22.049L8.61742 23.6007C8.56392 23.6542 8.45692 23.7077 8.34992 23.7077ZM11.7204 20.3367C11.6134 20.3367 11.5599 20.2832 11.4529 20.2297C11.2924 20.0692 11.2924 19.8552 11.4529 19.6947L12.9509 18.143C13.1114 17.9824 13.3253 17.9824 13.4858 18.143C13.6463 18.3035 13.6463 18.5175 13.4858 18.678L11.9879 20.2297C11.9344 20.2832 11.8274 20.3367 11.7204 20.3367ZM15.0373 16.9658C14.9303 16.9658 14.8233 16.9123 14.7698 16.8588C14.6093 16.6983 14.6093 16.4842 14.7698 16.3237L16.3213 14.772C16.4818 14.6115 16.6958 14.6115 16.8563 14.772C17.0168 14.9325 17.0168 15.1466 16.8563 15.3071L15.3048 16.8588C15.2513 16.9123 15.1443 16.9658 15.0373 16.9658ZM18.4078 13.5948C18.3008 13.5948 18.1938 13.5413 18.1403 13.4878C17.9798 13.3273 17.9798 13.1133 18.1403 12.9528L19.6918 11.4546C19.8523 11.294 20.0663 11.294 20.2267 11.4546C20.3872 11.6151 20.3872 11.8291 20.2267 11.9896L18.6753 13.4878C18.6218 13.5413 18.5148 13.5948 18.4078 13.5948ZM21.7782 10.2774C21.6712 10.2774 21.5642 10.2239 21.5107 10.1704C21.3502 10.0099 21.3502 9.79584 21.5107 9.63532L23.0622 8.08361C23.2227 7.92309 23.4367 7.92309 23.5972 8.08361C23.7577 8.24414 23.7577 8.45816 23.5972 8.61869L22.0457 10.1704C21.9922 10.2239 21.8852 10.2774 21.7782 10.2774ZM6.20995 21.5674C6.10295 21.5674 5.99595 21.5139 5.94245 21.4604C5.78196 21.2999 5.78196 21.0858 5.94245 20.9253L7.49393 19.3736C7.65443 19.2131 7.86843 19.2131 8.02892 19.3736C8.18942 19.5341 8.18942 19.7482 8.02892 19.9087L6.47745 21.4604C6.42395 21.5139 6.31695 21.5674 6.20995 21.5674ZM9.5804 18.1965C9.4734 18.1965 9.3664 18.143 9.31291 18.0894C9.15241 17.9289 9.15241 17.7149 9.31291 17.5544L10.8644 16.0027C11.0249 15.8421 11.2389 15.8421 11.3994 16.0027C11.5599 16.1632 11.5599 16.3772 11.3994 16.5377L9.8479 18.0894C9.7944 18.143 9.6874 18.1965 9.5804 18.1965ZM12.9509 14.8255C12.8439 14.8255 12.7369 14.772 12.6834 14.7185C12.5229 14.558 12.5229 14.3439 12.6834 14.1834L14.1813 12.6852C14.3418 12.5247 14.5558 12.5247 14.7163 12.6852C14.8768 12.8457 14.8768 13.0598 14.7163 13.2203L13.2183 14.7185C13.1648 14.772 13.0579 14.8255 12.9509 14.8255ZM16.2678 11.5081C16.1608 11.5081 16.0538 11.4546 16.0003 11.4011C15.8398 11.2405 15.8398 11.0265 16.0003 10.866L17.5518 9.31428C17.7123 9.15376 17.9263 9.15376 18.0868 9.31428C18.2473 9.4748 18.2473 9.68883 18.0868 9.84935L16.5353 11.4011C16.4818 11.4546 16.3748 11.5081 16.2678 11.5081ZM19.6383 8.13712C19.5313 8.13712 19.4243 8.08361 19.3708 8.03011C19.2103 7.86959 19.2103 7.65556 19.3708 7.49504L20.9222 5.94333C21.0827 5.78281 21.2967 5.78281 21.4572 5.94333C21.6177 6.10385 21.6177 6.31788 21.4572 6.4784L19.9058 8.03011C19.8523 8.08361 19.7453 8.13712 19.6383 8.13712ZM5.08647 24.3498C4.33748 23.7612 3.64199 23.0656 3.05349 22.37L22.3667 3.05394C23.0622 3.69603 23.7577 4.33812 24.3462 5.03371L5.08647 24.3498ZM2.6255 21.7814C1.66251 20.4438 0.913525 18.8921 0.485531 17.2868C-0.477455 13.7554 0.00403823 10.0634 1.82301 6.90646C3.64199 3.69603 6.58444 1.44873 10.1154 0.485603C13.6463 -0.477525 17.3378 0.00403878 20.4942 1.82328L21.7782 2.62589L2.6255 21.7814Z" fill-rule="evenodd" clip-rule="evenodd" fill="${c}"/></svg>`;
  }

  /**
   * SVG Icon: Wicketkeeper (assets/match-center/role-wicketkeeper.svg)
   */
  function iconWicketkeeper(color = '#ffffff', cls = '') {
    const c = color || '#ffffff';
    const k = cls ? ` class="${cls}"` : '';
    return `<svg${k} width="33" height="26" viewBox="0 0 33 26" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M3.39866 20.9131C4.76814 20.9586 5.24115 23.9995 5.23043 25.0153C4.33978 24.7812 3.61842 23.8856 3.51167 22.9847C3.44422 22.4134 3.38883 21.4705 3.39866 20.9131Z" fill="${c}"/><path d="M28.765 20.918L28.8396 20.9131C28.957 20.9671 28.7123 23.0419 28.6332 23.5305C28.5046 24.3234 27.7792 24.6941 27.0779 24.9322C27.0511 24.938 27.0248 24.9429 26.9975 24.9478L26.9801 24.9264C27.0529 23.7583 27.479 21.1784 28.765 20.918Z" fill="${c}"/><path d="M10.4396 18.6941C10.8782 18.6593 11.4084 18.6754 11.8493 18.6941C11.8059 18.955 11.7769 19.2007 11.6706 19.4454C10.1332 19.6205 8.59976 19.7438 7.07127 19.9895C6.67553 20.0529 6.14534 20.006 6.05958 20.5098C5.90726 21.4005 7.241 21.0409 7.65417 20.9846C8.50417 20.869 10.7317 20.5081 11.5518 20.5965L11.5687 20.5983C11.5754 20.9936 11.5196 21.3898 11.516 21.7855C11.5009 23.4391 12.0735 23.9769 10.331 24.7639C8.93699 25.517 7.70866 25.2347 6.28603 25.2186H6.26504C6.20697 23.3734 5.72145 20.081 3.40013 19.8296C3.36261 19.6795 3.33536 19.5281 3.30812 19.3762C3.52609 19.3177 3.76282 19.3003 3.9866 19.2721L5.23414 19.1252C6.82695 18.9452 8.84409 18.6848 10.4396 18.6941Z" fill="${c}"/><path d="M20.5736 18.6903C22.8399 18.6108 25.373 18.8265 27.617 19.1052C28.0985 19.1651 28.5836 19.2165 29.0615 19.3C29.0615 19.4787 29.0392 19.6466 29.0615 19.8262C28.4929 19.7922 27.9766 20.0272 27.5541 20.3992C26.1828 21.6057 25.9921 23.5076 25.8835 25.2152C25.2765 25.3094 24.6592 25.3715 24.0446 25.3474C23.6984 25.3335 23.3411 25.2621 22.9967 25.284C22.3803 25.0865 20.8326 24.6962 20.6464 23.9373C20.5628 23.5969 20.6567 22.9381 20.6678 22.5656C20.6875 21.9134 20.691 21.2439 20.6138 20.5953C21.2436 20.6141 21.8756 20.6998 22.5014 20.7726L24.3483 20.9768C24.7686 21.0255 25.2551 21.1255 25.6723 21.1233C25.8514 21.0183 26.0193 20.895 26.0604 20.6757C26.2007 19.9276 25.0813 20.0062 24.6195 19.9432C23.2768 19.7587 21.9087 19.6805 20.5745 19.4429C20.5718 19.4367 20.5691 19.4309 20.5669 19.4246L20.5548 19.3942C20.4543 19.1414 20.2533 18.7332 20.5745 18.6916L20.5736 18.6903Z" fill="${c}"/><path d="M25.1234 0.0485255C25.7559 -0.0108809 26.9909 0.0574587 27.1343 0.836443C27.2299 1.35591 27.1897 2.12373 27.2004 2.66286C27.2299 4.15651 27.2375 5.64837 27.229 7.14246C27.5622 5.77835 27.6828 3.92067 27.8467 2.50742C27.8776 2.2421 27.945 1.30276 28.025 1.11874C28.2273 0.653757 29.4583 1.11918 29.754 1.2648C30.4106 1.58818 30.3637 2.01073 30.319 2.64186C30.1908 4.45309 29.9604 6.47068 29.7334 8.26627L29.7486 8.26806C29.8362 7.69409 30.0716 7.10986 30.24 6.5551C30.5111 5.65909 30.7617 4.75638 31.0386 3.86215C32.4921 4.51071 32.2942 5.28389 32.1392 6.60334C32.0391 7.45468 31.9154 8.29888 31.7993 9.14799C31.7984 9.5817 31.5956 10.5809 31.4933 10.9882C30.8903 10.7739 30.7626 10.2548 30.2462 9.96449C29.4422 9.51247 28.678 9.97655 27.7092 9.14754C27.355 8.84426 26.9556 8.01078 26.5166 7.921C26.2615 7.86874 25.4848 7.90358 25.1864 7.90313H22.095C21.773 6.34963 21.5586 4.64248 21.2723 3.0586C21.0878 2.03931 20.9408 0.940963 22.1911 0.643037C23.9366 0.227191 23.7611 1.037 23.9536 2.33277L24.361 5.10746C24.4204 5.53134 24.4458 5.96639 24.5276 6.38626C24.5995 5.64658 24.5825 4.88993 24.578 4.14757L24.5718 1.13794C24.5655 0.563531 24.4083 0.131605 25.1234 0.0485255Z" fill="${c}"/><path d="M6.71183 0.0538775C7.71817 -0.179728 7.73246 0.37637 7.72129 1.14195C7.70164 2.52885 7.72219 3.91843 7.72308 5.30577C7.72308 5.78593 7.65787 6.27325 7.72263 6.75118C7.93346 5.21688 8.18314 3.68035 8.38102 2.15276C8.53065 0.997682 8.34886 0.363417 9.69645 0.546549C11.3862 0.776135 11.2964 1.78292 11.0105 3.20197L10.7037 4.70858C10.4951 5.76717 10.3276 6.8414 10.169 7.90893C8.99563 7.87811 7.72665 7.88794 6.55282 7.90938C5.01182 7.93797 4.65002 9.57678 3.19479 9.7282C2.08884 9.84344 2.03122 9.91535 1.25983 10.71C0.734555 11.2509 0.727409 11.0561 0.647009 10.5273C0.460749 9.37087 0.304863 8.20507 0.16327 7.04196C0.00559741 5.74529 -0.389255 4.54599 1.16291 3.94299C1.43716 4.94665 1.75876 5.93601 2.05892 6.93208C2.19872 7.39571 2.29833 7.88258 2.4636 8.33684C2.44126 7.78163 2.35908 7.21303 2.30905 6.65827L2.02274 3.33642C1.97405 2.75174 1.66719 1.68465 2.22597 1.32687C2.56767 1.10801 3.98181 0.584516 4.23954 1.1491C4.37577 1.44747 4.40614 2.08397 4.45036 2.43148C4.49994 2.82142 4.96001 6.48005 4.97832 6.50953C5.03415 6.28263 5.0078 5.60414 5.0078 5.34775L5.00601 2.39351C5.00601 1.95354 4.97252 1.29427 5.03862 0.874402C5.14314 0.208424 6.15618 -0.0448355 6.71183 0.0538775Z" fill="${c}"/><path d="M17.6727 5.80839C17.9264 5.77713 18.165 5.86467 18.3517 6.03664C19.0413 6.67314 19.3526 8.6532 19.7301 9.59477C20.2053 10.7802 20.5341 10.1929 20.6163 11.9014C21.6454 10.9428 22.0675 10.5502 22.0974 8.94577C22.5606 8.96587 23.0323 8.94577 23.4964 8.94488L26.1621 8.94577C26.9848 9.92307 27.2859 10.5323 28.7889 10.7771C29.7367 10.9312 29.4884 10.6355 30.1494 11.3792C30.4858 11.7575 30.9083 11.9112 31.3751 12.0693C31.0705 13.1194 30.9324 14.2446 30.5921 15.3617C30.3254 16.2032 29.8819 17.5445 29.3588 18.2699C28.5464 18.0895 27.7022 18.0318 26.874 17.9474C24.5268 17.708 22.4186 17.616 20.057 17.6205C19.7412 16.5025 19.1963 15.162 18.4705 14.2285C17.9336 13.5379 17.6915 13.2628 17.5173 12.3838C17.3337 11.456 17.2274 10.5127 17.0831 9.5778C16.942 8.66392 16.2617 6.06701 17.6727 5.80839Z" fill="${c}"/><path d="M14.0866 5.47101C15.8429 5.21239 15.0625 8.4257 14.9317 9.25069C14.807 10.0355 14.7177 10.8252 14.5748 11.6073C14.3559 12.807 14.284 12.9156 13.5533 13.8674C12.7466 14.9184 12.3696 16.0704 11.9185 17.2826C10.5481 17.1875 8.75026 17.3385 7.39374 17.4675L5.10011 17.6971C4.31532 17.7824 3.44477 17.9178 2.66623 17.9321C2.30756 17.0419 1.79792 16.2392 1.48704 15.3236C1.18107 14.4374 0.718774 12.69 0.645521 11.7319C1.08057 11.6234 1.44461 11.4845 1.75772 11.1495C2.41744 10.4433 2.23744 10.6054 3.23618 10.45C4.24073 10.2937 4.8942 9.60891 5.62361 8.95946C6.1596 8.48198 6.56026 8.60839 7.23607 8.60749L9.88301 8.60883C9.94822 10.0654 10.3386 10.7336 11.4361 11.5644C11.29 10.2351 11.9537 10.1668 12.3182 9.23818C12.7095 8.24212 12.8524 6.75026 13.4849 5.85023C13.6332 5.6394 13.8338 5.51434 14.0866 5.47101Z" fill="${c}"/></svg>`;
  }

  /**
   * SVG Icon: Teams (assets/match-center/Teams-icon.svg)
   */
  function iconTeams(color = '#ffffff', cls = '') {
    const c = color || '#ffffff';
    const k = cls ? ` class="${cls}"` : '';
    return `<svg${k} width="28" height="17" viewBox="0 0 28 17" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M5.9792 6.28261C7.71409 6.28261 9.12051 4.8762 9.12051 3.14131C9.12051 1.40641 7.71409 0 5.9792 0C4.2443 0 2.83789 1.40641 2.83789 3.14131C2.83789 4.8762 4.2443 6.28261 5.9792 6.28261Z" fill="${c}"/><path d="M21.4528 6.28261C23.1877 6.28261 24.5941 4.8762 24.5941 3.14131C24.5941 1.40641 23.1877 0 21.4528 0C19.7179 0 18.3115 1.40641 18.3115 3.14131C18.3115 4.8762 19.7179 6.28261 21.4528 6.28261Z" fill="${c}"/><path d="M13.7155 8.24258C15.4504 8.24258 16.8568 6.83617 16.8568 5.10127C16.8568 3.36637 15.4504 1.95996 13.7155 1.95996C11.9806 1.95996 10.5742 3.36637 10.5742 5.10127C10.5742 6.83617 11.9806 8.24258 13.7155 8.24258Z" fill="${c}"/><path d="M16.0391 9.59229C18.3461 9.59229 20.2234 11.469 20.2236 13.7759V15.6431C20.2234 16.1973 19.7727 16.6478 19.2188 16.6479H18.5244V14.2769C18.5244 14.074 18.36 13.9089 18.1572 13.9087C17.9542 13.9087 17.7891 14.0739 17.7891 14.2769V16.6382H10.1709V14.2769C10.1709 14.0739 10.0057 13.9087 9.80273 13.9087C9.59989 13.9089 9.43555 14.074 9.43555 14.2769V16.6479H8.74121C8.18718 16.6478 7.73658 16.1972 7.73633 15.6431V13.7759C7.73654 11.4691 9.613 9.59253 11.9199 9.59229H16.0391ZM8.30273 7.63232C9.47459 7.63232 10.5294 8.12243 11.2891 8.90186C8.8744 9.2133 7.00121 11.2778 7.00098 13.7759V14.6782H2.43457V12.3169C2.43457 12.1139 2.26941 11.9497 2.06641 11.9497C1.86359 11.9499 1.69922 12.114 1.69922 12.3169V14.688H1.00488C0.450845 14.6878 0.000205834 14.2373 0 13.6831V11.8169C0 9.50977 1.87731 7.63232 4.18457 7.63232H8.30273ZM23.7764 7.63232C26.0833 7.63252 27.96 9.50995 27.96 11.8169V13.6831C27.9598 14.2373 27.509 14.6878 26.9551 14.688H26.2607V12.3169C26.2607 12.114 26.0964 11.9499 25.8936 11.9497C25.6905 11.9497 25.5254 12.1139 25.5254 12.3169V14.6782H20.959V13.7759C20.9588 11.2778 19.0848 9.21308 16.6699 8.90186C17.4295 8.12235 18.4845 7.63242 19.6562 7.63232H23.7764Z" fill="${c}"/></svg>`;
  }

  /**
   * SVG Icon: Wagon Wheel (assets/match-center/WW-White.svg)
   */
  function iconWagon(color = '#ffffff', cls = '') {
    const c = color || '#ffffff';
    const k = cls ? ` class="${cls}"` : '';
    return `<svg${k} width="26" height="26" viewBox="0 0 26 26" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M21.1021 12.5546C21.0589 14.9012 20.3187 16.9235 18.7372 18.6559C17.8484 19.6291 16.7656 20.3538 15.4983 20.8329C14.7286 21.1238 13.9231 21.2766 13.0944 21.3348C12.1487 21.3999 11.2198 21.2954 10.3278 21.0213C8.51541 20.4642 7.06463 19.4338 5.96179 17.9755C5.21954 16.9945 4.71556 15.9129 4.42351 14.7484C4.19683 13.8452 4.13041 12.9214 4.19577 11.9945C4.3244 10.1803 4.95806 8.53273 6.12416 7.07445C7.10681 5.84493 8.35514 4.92598 9.89237 4.38073C11.7406 3.72505 13.5973 3.75068 15.4477 4.4044C15.9348 4.57596 16.3976 4.78795 16.8352 5.05022C18.0719 5.7907 19.0388 6.77373 19.7715 7.95889C20.4221 9.01094 20.8343 10.1438 21.0062 11.3487C21.0673 11.7747 21.0768 12.2075 21.1042 12.5556L21.1021 12.5546ZM17.3033 12.5911H17.3139C17.3139 11.7904 17.3139 10.9888 17.3139 10.1882C17.3139 10.061 17.3118 9.93185 17.2896 9.80762C17.1146 8.85318 16.6886 8.03086 15.8578 7.41856C15.1999 6.93444 14.4672 6.61893 13.6216 6.58836C13.029 6.56667 12.4354 6.56864 11.8429 6.57653C11.5814 6.58047 11.3126 6.59822 11.0595 6.65738C9.97883 6.90881 9.11638 7.4511 8.53544 8.35821C8.17907 8.9153 7.95344 9.50985 7.95133 10.1616C7.94606 11.7924 7.95133 13.4232 7.9566 15.0541C7.9566 15.2503 7.97558 15.4485 8.01249 15.6417C8.13163 16.2688 8.42579 16.8269 8.85174 17.3189C9.54233 18.1185 10.4522 18.5731 11.5382 18.6618C12.2225 18.717 12.9162 18.6805 13.6058 18.6835C13.6933 18.6835 13.7818 18.6766 13.8683 18.6618C15.3539 18.4025 16.444 17.6709 17.0271 16.3398C17.1979 15.9493 17.2991 15.5411 17.3012 15.1182C17.3065 14.2761 17.3033 13.4341 17.3033 12.592V12.5911Z" fill="${c}"/><path d="M12.8702 0.000985989C15.1065 0.0729632 17.1614 0.644837 19.055 1.75407C18.7081 2.32299 18.3686 2.88007 18.0407 3.41842C17.5515 3.18573 17.0876 2.94614 16.6079 2.74006C15.6358 2.322 14.6183 2.05776 13.544 1.99959C13.351 1.98973 13.1591 1.97001 12.9662 1.95916C12.8934 1.95522 12.8681 1.93155 12.8692 1.86155C12.8713 1.25023 12.8702 0.637935 12.8702 0V0.000985989Z" fill="${c}"/><path d="M12.3796 25.2599C12.0379 25.2363 11.7048 25.2225 11.3737 25.188C9.8892 25.0341 8.48693 24.623 7.1574 23.9919C6.8643 23.8529 6.58384 23.6902 6.29812 23.5394C6.24435 23.5108 6.20217 23.4842 6.2454 23.4151C6.57119 22.8955 6.89593 22.3739 7.22067 21.8543C7.22699 21.8445 7.23859 21.8366 7.25335 21.8208C7.28182 21.8346 7.31345 21.8474 7.34191 21.8632C8.49114 22.5287 9.72683 22.9872 11.0637 23.1894C11.4654 23.2495 11.8756 23.2643 12.2826 23.2909C12.3701 23.2968 12.3954 23.3205 12.3954 23.3984C12.3933 23.9939 12.3954 24.5895 12.3943 25.184C12.3943 25.1998 12.389 25.2156 12.3806 25.2589L12.3796 25.2599Z" fill="${c}"/><path d="M12.8691 25.2486C12.8691 24.6175 12.8691 24.0052 12.8691 23.3939C12.8691 23.3318 12.8818 23.2943 12.963 23.2933C14.788 23.2618 16.4476 22.7284 17.9859 21.8311C17.989 21.8291 17.9943 21.8282 18.008 21.8242C18.0259 21.8469 18.0491 21.8715 18.0649 21.8982C18.3728 22.3951 18.6775 22.893 18.9906 23.387C19.0497 23.4807 19.0265 23.5162 18.939 23.5674C17.8773 24.1876 16.7312 24.6185 15.5208 24.9064C14.7195 25.0967 13.9056 25.2131 13.079 25.2495C13.0146 25.2525 12.9493 25.2495 12.8691 25.2495V25.2486Z" fill="${c}"/><path d="M7.21819 3.41362C6.89661 2.8802 6.56239 2.32706 6.21973 1.75914C6.3357 1.6911 6.45063 1.61814 6.56977 1.55306C7.72849 0.923016 8.9705 0.499041 10.2768 0.229866C10.9263 0.0967576 11.5842 0.0375982 12.2474 0.00506057C12.3644 -0.000855359 12.396 0.0316823 12.395 0.141127C12.3887 0.699197 12.3887 1.25825 12.3918 1.81632C12.3918 1.91985 12.3613 1.95633 12.2432 1.96028C11.0802 2.00267 9.95104 2.20184 8.88299 2.64357C8.32735 2.8733 7.79175 3.14642 7.21819 3.41264V3.41362Z" fill="${c}"/><path d="M19.4577 2.02051C20.5753 2.73042 21.5358 3.56851 22.3371 4.56633C22.8168 5.16384 23.2639 5.78206 23.6392 6.44267C23.6909 6.53338 23.6803 6.57282 23.577 6.61818C23.0446 6.8489 22.5132 7.08258 21.9871 7.32612C21.8669 7.38232 21.8194 7.36556 21.7583 7.25907C21.4472 6.71579 21.0961 6.19716 20.686 5.71304C20.0608 4.97453 19.3375 4.33265 18.5352 3.76669C18.454 3.70951 18.4487 3.67204 18.5004 3.58823C18.7914 3.12087 19.0739 2.64858 19.3596 2.17728C19.3892 2.12798 19.4208 2.07967 19.4577 2.02051Z" fill="${c}"/><path d="M23.6335 18.8395C22.6182 20.6113 21.2507 22.0863 19.471 23.2429C19.4383 23.1975 19.4098 23.163 19.3866 23.1256C19.0861 22.6306 18.7877 22.1337 18.4841 21.6397C18.4377 21.5647 18.4693 21.5342 18.5305 21.4918C19.5321 20.7829 20.4051 19.9576 21.1157 18.9874C21.3582 18.6571 21.5649 18.3041 21.7831 17.958C21.8221 17.8959 21.8485 17.8712 21.9234 17.9107C22.4811 18.2114 23.041 18.5092 23.5998 18.8079C23.6071 18.8119 23.6124 18.8197 23.6314 18.8385L23.6335 18.8395Z" fill="${c}"/><path d="M3.42519 7.40053C2.82633 7.07516 2.23484 6.7557 1.63281 6.42835C2.67555 4.66244 3.99664 3.14796 5.80589 2.02295C5.82381 2.04661 5.84912 2.07422 5.86704 2.10479C6.17069 2.60764 6.47329 3.11247 6.77799 3.61532C6.81911 3.68237 6.80646 3.71885 6.73687 3.76519C5.84279 4.37355 5.0668 5.09233 4.41732 5.93042C4.06201 6.38891 3.72568 6.85824 3.45471 7.36602C3.44944 7.37588 3.4389 7.38377 3.42414 7.40053H3.42519Z" fill="${c}"/><path d="M3.41652 17.8701C3.66956 18.2576 3.8973 18.6372 4.15772 18.9961C4.63956 19.6607 5.20363 20.2621 5.84572 20.7975C6.13356 21.0381 6.4351 21.2639 6.73558 21.4907C6.81466 21.5498 6.81677 21.5853 6.76405 21.6681C6.46567 22.1414 6.17889 22.6206 5.88684 23.0978C5.85943 23.1432 5.82569 23.1856 5.79406 23.2309C3.9943 22.098 2.66583 20.5914 1.63574 18.8216C2.23777 18.5002 2.82609 18.1856 3.41652 17.8711V17.8701Z" fill="${c}"/><path d="M23.2113 12.8659C23.2514 12.8629 23.3125 12.856 23.3737 12.856C23.9494 12.8541 24.524 12.856 25.0997 12.8511C25.223 12.8501 25.2641 12.8817 25.2599 13.0029C25.2188 14.4642 24.9109 15.8771 24.3774 17.2476C24.2383 17.6055 24.0717 17.9536 23.9188 18.3066C23.8861 18.3825 23.8534 18.4229 23.7554 18.3687C23.2324 18.0847 22.7063 17.8037 22.1791 17.5267C22.0758 17.4724 22.0537 17.4261 22.1074 17.3166C22.5492 16.4174 22.8571 15.4788 23.0152 14.5007C23.1017 13.9662 23.147 13.4259 23.2124 12.8669L23.2113 12.8659Z" fill="${c}"/><path d="M3.19512 7.79435C3.01905 8.22622 2.84192 8.63639 2.68377 9.05248C2.44127 9.69238 2.28207 10.352 2.19666 11.0254C2.14395 11.4484 2.12181 11.8754 2.09018 12.3003C2.0849 12.3753 2.05644 12.3989 1.97947 12.3989C1.35214 12.3989 0.723751 12.3999 0.0964187 12.4029C0.0215606 12.4029 0.00047375 12.3802 0.00258243 12.3092C0.0552994 10.496 0.460166 8.75865 1.27939 7.10909C1.28993 7.08641 1.30258 7.06472 1.31313 7.04303C1.41434 6.83597 1.41645 6.83203 1.62416 6.94345C2.14922 7.22445 2.67112 7.51039 3.19512 7.79435Z" fill="${c}"/><path d="M1.05335 12.8619C1.35594 12.8619 1.65959 12.8649 1.96219 12.8599C2.05919 12.859 2.08871 12.8885 2.09082 12.9802C2.11612 14.4434 2.46511 15.8406 3.08084 17.1825C3.20631 17.4566 3.20947 17.4576 2.93534 17.6045C2.45562 17.8619 1.97379 18.1133 1.49512 18.3726C1.40761 18.4199 1.39179 18.3706 1.36227 18.3164C1.06916 17.7771 0.857241 17.2091 0.662188 16.6333C0.335342 15.671 0.144507 14.684 0.0422357 13.6813C0.0179859 13.4446 0.0222032 13.205 0.00111644 12.9674C-0.00837262 12.8629 0.04329 12.8511 0.1308 12.8511C0.438668 12.853 0.74548 12.8511 1.05335 12.8511V12.8609V12.8619Z" fill="${c}"/><path d="M22.0529 7.81588C22.559 7.58319 23.0492 7.35641 23.5395 7.13062C23.6217 7.09216 23.7093 7.06258 23.7873 7.01821C23.8906 6.95905 23.9381 6.99061 23.9823 7.08625C24.3556 7.88884 24.6582 8.71214 24.8764 9.56305C25.1042 10.4514 25.2317 11.3516 25.2591 12.2647C25.2623 12.384 25.2243 12.4066 25.1042 12.4047C24.4895 12.3978 23.8748 12.3997 23.2601 12.3988C23.239 12.3988 23.2169 12.3958 23.1726 12.3928C23.1652 10.7906 22.7667 9.2712 22.0508 7.81588H22.0529Z" fill="${c}"/><path d="M13.8962 12.6363C13.8962 13.4863 13.8941 14.3362 13.8983 15.1861C13.8983 15.3015 13.8688 15.3399 13.7381 15.3389C13.0011 15.333 12.263 15.332 11.5261 15.3389C11.3837 15.3409 11.3616 15.2965 11.3626 15.1782C11.3668 13.5937 11.3647 12.0093 11.3647 10.4248C11.3647 10.2936 11.37 10.1615 11.3626 10.0304C11.3584 9.94163 11.3953 9.91797 11.4849 9.91797C12.2441 9.92191 13.0042 9.92388 13.7634 9.92191C13.8667 9.92191 13.8983 9.95248 13.8983 10.0501C13.8952 10.9118 13.8962 11.7746 13.8962 12.6363Z" fill="${c}"/><path d="M13.8958 15.7905C13.8958 16.0045 13.9011 16.2096 13.8937 16.4137C13.8874 16.5833 13.7809 16.671 13.5964 16.671C12.9522 16.671 12.3069 16.671 11.6627 16.671C11.4824 16.671 11.377 16.5882 11.3696 16.4235C11.3612 16.2155 11.3675 16.0065 11.3675 15.7905H13.8958Z" fill="${c}"/><path d="M11.3682 9.4666C11.3682 9.24376 11.3598 9.02783 11.3714 8.8119C11.3787 8.66992 11.4905 8.58611 11.6465 8.58512C12.296 8.58414 12.9455 8.58315 13.5939 8.58512C13.7637 8.58512 13.8786 8.6709 13.8881 8.82373C13.9007 9.03572 13.8912 9.24771 13.8912 9.46561H11.3682V9.4666Z" fill="${c}"/></svg>`;
  }

  /**
   * SVG Icon: Commentary (assets/match-center/commentry-icon.svg)
   */
  function iconCommentary(color = '#ffffff', cls = '') {
    const c = color || '#ffffff';
    const k = cls ? ` class="${cls}"` : '';
    return `<svg${k} width="18" height="25" viewBox="0 0 18 25" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M18 12.226C18 12.0522 17.9282 11.8856 17.8004 11.7628C17.6726 11.6399 17.4993 11.5709 17.3185 11.5709C17.1378 11.5709 16.9645 11.6399 16.8367 11.7628C16.7089 11.8856 16.6371 12.0522 16.6371 12.226C16.6371 16.2738 13.2108 19.5674 9.00025 19.5674C4.78968 19.5674 1.36331 16.2743 1.36331 12.226C1.36331 12.0522 1.2915 11.8855 1.16366 11.7626C1.03583 11.6397 0.862444 11.5707 0.681657 11.5707C0.50087 11.5707 0.327488 11.6397 0.199653 11.7626C0.0718171 11.8855 0 12.0522 0 12.226C0 16.6042 3.42809 20.3104 7.94757 20.8184L8.31834 20.8601V24.3447C8.31834 24.5185 8.39016 24.6852 8.518 24.8081C8.64583 24.931 8.81921 25 9 25C9.18079 25 9.35417 24.931 9.48201 24.8081C9.60984 24.6852 9.68166 24.5185 9.68166 24.3447V20.8601L10.0524 20.8184C14.5717 20.3104 18 16.6041 18 12.226ZM8.99995 17.4354C7.77609 17.4339 6.58864 17.035 5.63023 16.3033C4.67182 15.5716 3.99865 14.5501 3.71994 13.4044H6.4232C6.51272 13.4044 6.60136 13.3875 6.68406 13.3545C6.76676 13.3216 6.84191 13.2733 6.90521 13.2125C6.9685 13.1516 7.01871 13.0794 7.05297 12.9999C7.08723 12.9204 7.10486 12.8351 7.10486 12.7491C7.10486 12.663 7.08723 12.5778 7.05297 12.4983C7.01871 12.4188 6.9685 12.3466 6.90521 12.2857C6.84191 12.2249 6.76676 12.1766 6.68406 12.1437C6.60136 12.1107 6.51272 12.0938 6.4232 12.0938H3.58021V9.37298H6.42341C6.5129 9.37298 6.60151 9.35604 6.68419 9.32311C6.76686 9.29019 6.84199 9.24193 6.90527 9.1811C6.96854 9.12027 7.01874 9.04805 7.05299 8.96856C7.08723 8.88908 7.10486 8.80389 7.10486 8.71786C7.10486 8.63183 7.08723 8.54664 7.05299 8.46715C7.01874 8.38767 6.96854 8.31545 6.90527 8.25462C6.84199 8.19378 6.76686 8.14553 6.68419 8.1126C6.60151 8.07968 6.5129 8.06274 6.42341 8.06274H3.58021V5.34195H6.42341C6.60419 5.34195 6.77757 5.27291 6.90541 5.15001C7.03325 5.02712 7.10506 4.86043 7.10506 4.68663C7.10506 4.51283 7.03325 4.34615 6.90541 4.22325C6.77757 4.10035 6.60419 4.03131 6.42341 4.03131H3.72009C3.99719 2.88491 4.66983 1.86246 5.62848 1.13045C6.58713 0.398445 7.77532 0 8.99957 0C10.2238 0 11.412 0.398445 12.3707 1.13045C13.3293 1.86246 14.0019 2.88491 14.279 4.03131H11.5765C11.3957 4.03131 11.2223 4.10035 11.0945 4.22325C10.9667 4.34615 10.8948 4.51283 10.8948 4.68663C10.8948 4.86043 10.9667 5.02712 11.0945 5.15001C11.2223 5.27291 11.3957 5.34195 11.5765 5.34195H14.4189V8.06274H11.5765C11.487 8.06274 11.3984 8.07968 11.3157 8.1126C11.233 8.14553 11.1579 8.19378 11.0946 8.25462C11.0314 8.31545 10.9812 8.38767 10.9469 8.46715C10.9127 8.54664 10.895 8.63183 10.895 8.71786C10.895 8.80389 10.9127 8.88908 10.9469 8.96856C10.9812 9.04805 11.0314 9.12027 11.0946 9.1811C11.1579 9.24193 11.233 9.29019 11.3157 9.32311C11.3984 9.35604 11.487 9.37298 11.5765 9.37298H14.4189V12.0938H11.5765C11.487 12.0938 11.3983 12.1107 11.3156 12.1437C11.2329 12.1766 11.1578 12.2249 11.0945 12.2857C11.0312 12.3466 10.981 12.4188 10.9467 12.4983C10.9125 12.5778 10.8948 12.663 10.8948 12.7491C10.8948 12.8351 10.9125 12.9204 10.9467 12.9999C10.981 13.0794 11.0312 13.1516 11.0945 13.2125C11.1578 13.2733 11.2329 13.3216 11.3156 13.3545C11.3983 13.3875 11.487 13.4044 11.5765 13.4044H14.279C14.0005 14.55 13.3275 15.5715 12.3692 16.3032C11.411 17.0349 10.2237 17.4338 8.99995 17.4354Z" fill-rule="evenodd" clip-rule="evenodd" fill="${c}"/></svg>`;
  }

  /**
   * SVG Icon: Full Scorecard tab icon (assets/match-center/role-allrounder.svg)
   */
  function iconScorecard(color = '#ffffff', cls = '') {
    return iconAllrounder(color, cls);
  }

  /**
   * Icon: bat (used in Batting headers)
   */
  function iconBat(color = '#ffffff', cls = 'mc-th-icon') {
    return iconBatter(color, cls);
  }

  /**
   * Icon: ball (used in Bowling headers)
   */
  function iconBall(color = '#ffffff', cls = 'mc-th-icon') {
    return iconBowler(color, cls);
  }

  /**
   * Tab icon resolver by tab key
   */
  function tabIcon(tabKey, color = '#ffffff', cls = '') {
    switch (tabKey) {
      case 'scorecard': return iconScorecard(color, cls);
      case 'commentary': return iconCommentary(color, cls);
      case 'wagon': return iconWagon(color, cls);
      case 'teams': return iconTeams(color, cls);
      case 'charts': return iconManhattan(color, cls);
      case 'info': return iconMatchInfo(color, cls);
      default: return '';
    }
  }

  /**
   * Icon: player role (white icons from the design, assets/match-center/role-<role>.svg)
   */
  function roleIcon(role, color = '#ffffff') {
    switch (role) {
      case 'bowler': return iconBowler(color);
      case 'allrounder': return iconAllrounder(color);
      case 'wicketkeeper': return iconWicketkeeper(color);
      case 'batter':
      default:
        return iconBatter(color);
    }
  }

  /**
   * Helper: "Rovman Powell" -> "R Powell"
   */
  function shortName(name) {
    const parts = String(name || '').trim().split(/\s+/);
    if (parts.length < 2) return parts[0] || '';
    return `${parts[0][0]} ${parts.slice(1).join(' ')}`;
  }

  /**
   * Helper: 1 -> "1st"
   */
  function ordinal(n) {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  /**
   * Helper: round a chart maximum up so each of `steps` ticks is 1, 2 or 5 x 10^n
   */
  function niceMax(v, steps) {
    const step = Math.pow(10, Math.floor(Math.log10(v / steps)));
    const candidates = [1, 2, 5, 10].map(m => m * step);
    const s = candidates.find(c => c * steps >= v) || candidates[candidates.length - 1];
    return s * steps;
  }

  /**
   * Helper: one decimal
   */
  function round(v) {
    return Math.round(v * 10) / 10;
  }

  /**
   * Helper: "2025-12-02" -> "02 Dec 2025"
   */
  function formatDate(value) {
    if (!value) return '';
    const d = new Date(`${value}T00:00:00`);
    if (isNaN(d)) return String(value);
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  /**
   * Helper: a hex colour, or the default purple
   */
  function safeColor(c) {
    return /^#[0-9a-f]{3,8}$/i.test(String(c)) ? c : '#38004f';
  }

  /**
   * Helper: light team colours (e.g. Sharjah orange) get a white score instead of yellow
   */
  function isLight(c) {
    const hex = safeColor(c).replace('#', '');
    const full = hex.length === 3 ? hex.split('').map(ch => ch + ch).join('') : hex.slice(0, 6);
    const n = parseInt(full, 16);
    const lum = (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) / 255;
    return lum > 0.55;
  }

  /**
   * Helper: Escape text before it is placed into HTML
   */
  function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMatchCenterPage);
  } else {
    initMatchCenterPage();
  }
})();
