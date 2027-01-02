"""Builds app/photos.json: the score feed's player id -> API-Football player id, whose headshot the app shows.

Needs the API-Football key in .apikey (never committed). The free plan allows 100 requests a day and 10 a
minute, so every answer is kept in tools/.photos-cache/ and never asked for twice; when the day's allowance
runs low the script stops, and running it again another day carries on. The score feed itself has no limit.

Run from the project root:  python3 -I tools/fetch_photos.py [league ...]     (default: the five big leagues)
"""
import json, os, re, sys, time, unicodedata, urllib.request, urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, 'tools', '.photos-cache')
OUT = os.path.join(ROOT, 'app', 'photos.json')
FEED = 'https://site.api.espn.com/apis/site/v2/sports/soccer'
API = 'https://v3.football.api-sports.io'
LEAGUES = {'eng.1': 39, 'esp.1': 140, 'ita.1': 135, 'ger.1': 78, 'fra.1': 61}
LIST_SEASON = 2025   # the newest season whose team list the free plan gives; promoted clubs are found by name
KEEP_BACK = 4        # requests left untouched each day
remaining = None

def plain(s):
    s = unicodedata.normalize('NFD', str(s or '').lower())
    s = ''.join(c for c in s if not unicodedata.combining(c))
    for a, b in (('ø', 'o'), ('ł', 'l'), ('đ', 'd'), ('ß', 'ss'), ('æ', 'ae'), ('ı', 'i')): s = s.replace(a, b)
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()

def cached(name, fetch):
    path = os.path.join(CACHE, name)
    if os.path.exists(path):
        with open(path) as f: return json.load(f)
    data = fetch()
    if data is not None:
        with open(path, 'w') as f: json.dump(data, f)
    return data

def feed(path):
    req = urllib.request.Request(f'{FEED}/{path}', headers={'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as r: return json.load(r)

class OutOfRequests(Exception): pass

def api(path):
    """One API-Football request. Raises OutOfRequests when today's allowance is nearly gone."""
    global remaining
    if remaining is not None and remaining <= KEEP_BACK: raise OutOfRequests()
    key = open(os.path.join(ROOT, '.apikey')).read().strip()
    time.sleep(7)  # 10 a minute allowed
    req = urllib.request.Request(f'{API}/{path}', headers={'x-apisports-key': key})
    with urllib.request.urlopen(req, timeout=30) as r:
        left = r.headers.get('x-ratelimit-requests-remaining')
        data = json.load(r)
    if left is not None: remaining = int(left)
    errors = data.get('errors')
    if errors:  # a refusal is not an answer: do not cache it
        if 'requests' in json.dumps(errors).lower() or 'rateLimit' in json.dumps(errors): raise OutOfRequests()
        print('  API refused:', errors); return None
    return data

WORDS = {'fc', 'afc', 'cf', 'sc', 'ac', 'as', 'ss', 'us', 'ssc', 'rc', 'rcd', 'ud', 'cd', 'sv', 'vfb', 'vfl', 'tsg', 'bsc', 'fsv',
         'ogc', 'stade', 'de', 'club', 'calcio', '1', '04', '05', '1846', '1899', '1910', 'and', 'hove', 'wanderers', 'hotspur', 'united', 'city'}
ALIASES = {'wolverhampton wanderers': 'wolves', 'internazionale': 'inter', 'paris saint germain': 'paris saint germain', 'psg': 'paris saint germain',
           'borussia monchengladbach': 'borussia monchengladbach', 'bayern munich': 'bayern munchen', 'cologne': 'koln', 'fc cologne': 'koln',
           'athletic club': 'athletic club', 'atletico madrid': 'atletico madrid', 'real betis': 'real betis', 'mainz': 'mainz 05', 'ac milan': 'ac milan', 'as roma': 'as roma'}

def club_keys(name):
    p = plain(name); p = ALIASES.get(p, p)
    core = ' '.join(w for w in p.split() if w not in WORDS) or p
    return {p, core}

def same_club(a, b):
    ka, kb = club_keys(a), club_keys(b)
    return bool(ka & kb)

def their_team(league, ours):
    """The API-Football team for one of the feed's teams, or None. ours = {id, names}."""
    listed = cached(f'teams_{league}_{LIST_SEASON}.json', lambda: api(f'teams?league={LEAGUES[league]}&season={LIST_SEASON}'))
    pool = [t['team'] for t in (listed or {}).get('response', [])]
    hits = [t for t in pool if any(same_club(t['name'], n) for n in ours['names'])]
    exact = [t for t in hits if any(plain(t['name']) == plain(n) for n in ours['names'])]
    if len(exact) == 1: return exact[0]
    if len(hits) == 1: return hits[0]
    if hits: return None  # two candidates: better none than the wrong club
    # Not in last season's list: promoted. Ask by name; the answer must be a club of the same country and name.
    word = max((w for n in ours['names'] for w in plain(n).split() if w not in WORDS), key=len, default='')
    if len(word) < 4: return None
    found = cached(f'search_{league}_{ours["id"]}.json', lambda: api('teams?search=' + urllib.parse.quote(word)))
    country = {'eng.1': 'England', 'esp.1': 'Spain', 'ita.1': 'Italy', 'ger.1': 'Germany', 'fra.1': 'France'}[league]
    pool = [t['team'] for t in (found or {}).get('response', []) if t['team'].get('country') == country and not t['team'].get('national')]
    exact = [t for t in pool if any(plain(t['name']) == plain(n) for n in ours['names'])]
    hits = exact or [t for t in pool if any(same_club(t['name'], n) for n in ours['names']) and not re.search(r'\b(u\d\d|w|women|ii|b)\b', plain(t['name']))]
    return hits[0] if len(hits) == 1 else None

def same_player(ours, theirs):
    """ours: the feed's full name. theirs: 'K. Darlow', 'Bruno Fernandes', 'Dermot William Mee'."""
    a, b = plain(ours).split(), plain(theirs).split()
    if not a or not b: return False
    if a == b or set(a) <= set(b) or set(b) <= set(a): return True
    # 'k darlow' against 'karl darlow': same last word(s), first word an initial of ours
    if len(b[0]) == 1 and len(b) > 1:
        rest = b[1:]
        return a[-len(rest):] == rest and any(w.startswith(b[0]) for w in a[:-len(rest)] or a)
    return a[-1] == b[-1] and a[0][0] == b[0][0]

def match_squad(ours, theirs):
    """feed id -> their id. A player is matched by name; the shirt number settles two with matching names."""
    out, taken = {}, set()
    for o in ours:
        named = [t for t in theirs if same_player(o['name'], t.get('name'))]
        if len(named) > 1:
            numbered = [t for t in named if o['number'] and str(t.get('number')) == o['number']]
            full = [t for t in named if plain(t.get('name')) == plain(o['name'])]
            named = full if len(full) == 1 else numbered
        if len(named) == 1 and named[0]['id'] not in taken:
            taken.add(named[0]['id']); out[o['id']] = named[0]['id']
    return out

def main(leagues):
    os.makedirs(CACHE, exist_ok=True)
    photos = json.load(open(OUT)) if os.path.exists(OUT) else {}
    try:
        for league in leagues:
            teams = cached(f'feed_teams_{league}.json', lambda: feed(f'{league}/teams'))
            teams = [t['team'] for t in teams['sports'][0]['leagues'][0]['teams']]
            print(f'{league}: {len(teams)} teams')
            for t in teams:
                ours = {'id': str(t['id']), 'names': [n for n in (t.get('displayName'), t.get('shortDisplayName'), t.get('name'), t.get('location')) if n]}
                theirs = their_team(league, ours)
                if not theirs: print(f'  {ours["names"][0]}: no matching club'); continue
                squad = cached(f'squad_{theirs["id"]}.json', lambda: api(f'players/squads?team={theirs["id"]}'))
                players = ((squad or {}).get('response') or [{}])[0].get('players') or []
                roster = cached(f'feed_roster_{ours["id"]}.json', lambda: feed(f'{league}/teams/{ours["id"]}/roster'))
                mine = [{'id': str(a['id']), 'name': a.get('displayName') or a.get('fullName') or '', 'number': str(a.get('jersey') or '')} for a in roster.get('athletes', [])]
                got = match_squad(mine, players)
                photos.update({k: v for k, v in got.items()})
                print(f'  {ours["names"][0]} = {theirs["name"]}: {len(got)} of {len(mine)} players')
    except OutOfRequests:
        print('Stopped: today\'s request allowance is nearly used. Run again tomorrow to carry on.')
    with open(OUT, 'w') as f: json.dump(dict(sorted(photos.items(), key=lambda kv: int(kv[0]))), f, separators=(',', ':'))
    print(f'{len(photos)} players in app/photos.json; requests left today: {remaining if remaining is not None else "not used"}')

if __name__ == '__main__':
    main(sys.argv[1:] or list(LEAGUES))
